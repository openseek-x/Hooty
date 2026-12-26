import { crc32, deflateSync } from "node:zlib";
import { it } from "node:test";
import assert from "node:assert/strict";
import type { Tree, WindowInfo } from "../host/native.ts";
import { cleanFrame, type Frame } from "../host/frame.ts";
const window: WindowInfo = {
	target: "draft-a",
	width: 32,
	height: 16,
	resizable: true,
	minimized: false,
};
const bindings = [
	"body",
	"submit",
	"normal",
	"priority",
	"flag",
	"pages",
] as const;
const roles = [
	"textField",
	"button",
	"radioButton",
	"radioButton",
	"checkBox",
	"scrollBar",
] as const;
const tree: Tree = [
	{ role: "window", parent: -1 },
	...bindings.map((ref, i) => ({
		ref,
		parent: 0,
		role: roles[i],
		enabled: true,
	})),
];
const boxes = bindings.map((ref, i) => ({
	ref,
	x: i * 5,
	y: 3,
	width: 4,
	height: 8,
	masked: i === 0,
}));
function chunk(tag: string, buf: Buffer) {
	const bytes = Buffer.alloc(12 + buf.length);
	bytes.writeUInt32BE(buf.length);
	bytes.write(tag, 4);
	buf.copy(bytes, 8);
	bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), buf.length + 8);
	return bytes;
}
function mock(
	rawPixel?: number,
	options: {
		width?: number;
		format?: number;
		extra?: number;
		filter?: number;
		metadataSize?: number;
	} = {},
): Frame {
	const header = Buffer.from([0, 0, 0, 32, 0, 0, 0, 16, 8, 2, 0, 0, 0]);
	header[3] = options.width ?? 32;
	header[9] = options.format ?? 2;
	const bytes = Buffer.alloc(97 * 16 + (options.extra ?? 0));
	bytes[0] = options.filter ?? 0;
	for (let y = 3; y < 11; y++) bytes.fill(21, y * 97 + 1, y * 97 + 13);
	if (rawPixel) bytes[rawPixel] = 42;
	const png = Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", header),
		chunk(
			"eXIf",
			options.metadataSize
				? Buffer.alloc(options.metadataSize)
				: Buffer.from("not for delivery"),
		),
		chunk("IDAT", deflateSync(bytes)),
		chunk("IEND", Buffer.alloc(0)),
	]).toString("base64");
	const { target, width, height } = window;
	return { target, width, height, boxes, png };
}
it("redacted PNG strips metadata; fail closed on exposed pixels, wrong window, corrupt frame or mapping", () => {
	const frame = mock();
	const safe = cleanFrame(frame, window, tree);
	assert.equal(
		Buffer.from(safe.image.data, "base64").includes("not for delivery"),
		false,
	);
	for (const bad of [
		mock(3 * 97 + 2),
		mock(3 * 97 + 94),
		{ ...frame, width: 60 },
		{ ...frame, target: "draft-b" as const },
		{ ...frame, png: frame.png.slice(0, -4) },
		{ ...frame, boxes: boxes.map((b) => ({ ...b, masked: false })) },
		{ ...frame, boxes: boxes.map((b) => ({ ...b, x: 0 })) },
	]) {
		assert.throws(() => cleanFrame(bad, window, tree));
	}
});

it("PNG rejects wrong header, alpha, bad CRC, illegal filter, oversized file or expanding data", () => {
	const frame = mock();
	const crc = Buffer.from(frame.png, "base64");
	crc[32] ^= 1;
	for (const bad of [
		mock(undefined, { width: 31 }),
		mock(undefined, { format: 6 }),
		{ ...frame, png: crc.toString("base64") },
		mock(undefined, { extra: 1 }),
		mock(undefined, { filter: 5 }),
		mock(undefined, { metadataSize: 65_500 }),
	])
		assert.throws(() => cleanFrame(bad, window, tree));
});
it("image boxes must match all six reviewed semantic roles exactly once within the selected window", () => {
	const frame = mock();
	const extra = { ...frame, note: "never forwarded" };
	assert.throws(() => cleanFrame(extra, window, tree));
	assert.throws(() => cleanFrame(frame, window, tree.slice(0, -1)));
	assert.throws(() =>
		cleanFrame(
			frame,
			window,
			tree.map((n) => (n.ref === "flag" ? { ...n, role: "button" } : n)),
		),
	);
	assert.throws(() =>
		cleanFrame(frame, { ...window, minimized: true, resizable: false }, tree),
	);
	for (const items of [
		boxes.slice(1),
		[...boxes, boxes[1]],
		...[
			{ ref: "priority" as const },
			{ ref: "mystery" as never },
			{ x: -1 },
			{ x: 31 },
			{ width: 0 },
			{ height: 14 },
			{ x: 5.5 },
			{ text: "hidden" },
		].map((patch) =>
			boxes.map((box) => (box.ref === "flag" ? { ...box, ...patch } : box)),
		),
	]) {
		assert.throws(() => cleanFrame({ ...frame, boxes: items }, window, tree));
	}
});
