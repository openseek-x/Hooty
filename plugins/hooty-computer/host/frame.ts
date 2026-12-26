import { crc32, inflateSync, deflateSync } from "node:zlib";
import type { Answer } from "../contract.ts";
import { tree, windowInfo, type Tree, type WindowInfo } from "./native.ts";
type Boxes = NonNullable<Answer["boxes"]>;
export type Frame = {
	target: WindowInfo["target"];
	width: number;
	height: number;
	boxes: Boxes;
	png: string;
};
const signature = Buffer.from("89504e470d0a1a0a", "hex");
function requireSafe(ok: unknown): asserts ok {
	if (!ok) throw Error("invalid_frame");
}
function chunk(kind: string, bytes: Buffer) {
	const out = Buffer.alloc(bytes.length + 12);
	out.writeUInt32BE(bytes.length);
	out.write(kind, 4, "ascii");
	bytes.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
	return out;
}
function paeth(a: number, b: number, c: number) {
	const p = a + b - c,
		x = Math.abs(p - a),
		y = Math.abs(p - b),
		z = Math.abs(p - c);
	return x <= y && x <= z ? a : y <= z ? b : c;
}
// Accept just the bounded, non-interlaced RGB8 PNG emitted by the private host.
// Rebuild it in memory; no EXIF, profiles, text chunks or hidden alpha data survive.
export function cleanFrame(
	frame: Frame,
	window: WindowInfo,
	nodes: Tree,
): { boxes: Boxes; image: NonNullable<Answer["image"]> } {
	const { target, width, height, boxes, png } = frame;
	requireSafe(
		Object.keys(frame).length === 5 &&
			windowInfo(window) &&
			tree(nodes) &&
			target === window.target &&
			width === window.width &&
			height === window.height &&
			!window.minimized &&
			width > 0 &&
			height > 0 &&
			width <= 1024 &&
			height <= 768,
	);
	requireSafe(
		Array.isArray(boxes) &&
			boxes.length === 6 &&
			typeof png === "string" &&
			png.length <= 88000,
	);
	const allowed = new Uint8Array(width * height),
		refs = new Set(nodes.flatMap((n) => (n.ref ? [n.ref] : [])));
	requireSafe(refs.size === 6);
	for (const box of boxes) {
		const { ref, x, y, width: w, height: h, masked } = box;
		requireSafe(
			Object.keys(box).length === 6 &&
				refs.delete(ref) &&
				masked === (ref === "body"),
		);
		requireSafe(
			[x, y, w, h].every(Number.isSafeInteger) &&
				x >= 0 &&
				y >= 0 &&
				w >= 2 &&
				h >= 2 &&
				x + w <= width &&
				y + h <= height,
		);
		for (let row = y; row < y + h; row++)
			for (let col = x; col < x + w; col++) {
				const i = row * width + col;
				requireSafe(!allowed[i]);
				allowed[i] = masked ? 2 : 1;
			}
	}
	const input = Buffer.from(png, "base64");
	requireSafe(
		input.length <= 65536 &&
			input.toString("base64") === png &&
			input.subarray(0, 8).equals(signature),
	);
	const header = input.subarray(16, 29);
	requireSafe(
		input.length >= 45 &&
			header.readUInt32BE() === width &&
			header.readUInt32BE(4) === height &&
			header.subarray(8).equals(Buffer.from([8, 2, 0, 0, 0])),
	);
	const data: Buffer[] = [];
	let ended = false;
	for (let pos = 8; pos < input.length; ) {
		const n = input.readUInt32BE(pos),
			end = pos + n + 12;
		requireSafe(end <= input.length && !ended);
		const type = input.toString("latin1", pos + 4, pos + 8);
		requireSafe(
			crc32(input.subarray(pos + 4, end - 4)) === input.readUInt32BE(end - 4),
		);
		if (pos === 8) requireSafe(type === "IHDR" && n === 13);
		else if (type === "IDAT") data.push(input.subarray(pos + 8, end - 4));
		else if (type === "IEND") {
			requireSafe(n === 0);
			ended = true;
		} else
			requireSafe(
				["eXIf", "sRGB", "iCCP", "gAMA", "cHRM", "pHYs"].includes(type),
			);
		pos = end;
	}
	requireSafe(ended && data.length);
	const stride = width * 3 + 1,
		bytes = stride * height;
	const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: bytes });
	requireSafe(pixels.length === bytes);
	const output = Buffer.alloc(bytes);
	let mask = -1,
		background = -1;
	for (let y = 0; y < height; y++) {
		const row = y * stride,
			filter = pixels[row];
		requireSafe(filter <= 4);
		for (let x = 1; x < stride; x++) {
			const i = row + x,
				left = x > 3 ? pixels[i - 3] : 0,
				up = y ? pixels[i - stride] : 0,
				corner = x > 3 && y ? pixels[i - stride - 3] : 0;
			pixels[i] +=
				filter === 0
					? 0
					: filter === 1
						? left
						: filter === 2
							? up
							: filter === 3
								? (left + up) >> 1
								: paeth(left, up, corner);
		}
		for (let x = 0; x < width; x++) {
			const i = row + 1 + x * 3,
				kind = allowed[y * width + x],
				rgb = pixels.readUIntBE(i, 3);
			if (kind === 2) {
				if (mask === -1) mask = rgb;
				requireSafe(rgb === mask);
			}
			if (!kind) {
				if (background === -1) background = rgb;
				requireSafe(rgb === background);
			}
			output.writeUIntBE(
				kind === 1 ? rgb : kind === 2 ? 0x2b303d : 0xebedf2,
				i,
				3,
			);
		}
	}
	requireSafe(mask >= 0 && background >= 0 && mask !== background);
	const result = Buffer.concat([
		signature,
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(output)),
		chunk("IEND", Buffer.alloc(0)),
	]);
	requireSafe(result.length <= 65536);
	return {
		boxes,
		image: {
			type: "image",
			mimeType: "image/png",
			data: result.toString("base64"),
		},
	};
}
