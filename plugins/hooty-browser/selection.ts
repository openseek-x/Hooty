import type { Rect, Reference } from "./contract.ts";

export type Point = { x: number; y: number };
export type Mark = { from: Point; to: Point; kind: "box" | "arrow" };
export function bounds({ from, to }: Mark): Rect {
	return {
		x: Math.min(from.x, to.x),
		y: Math.min(from.y, to.y),
		width: Math.abs(from.x - to.x),
		height: Math.abs(from.y - to.y),
	};
}
export function picked(snapshot: Reference, area: Rect) {
	let text = "",
		block = -1,
		gap = false;
	for (const glyph of snapshot.glyphs) {
		const x = glyph.x + glyph.width / 2,
			y = glyph.y + glyph.height / 2;
		if (
			x < area.x ||
			y < area.y ||
			x >= area.x + area.width ||
			y >= area.y + area.height ||
			snapshot.masks.some(
				(m) =>
					x >= m.x && x <= m.x + m.width && y >= m.y && y <= m.y + m.height,
			)
		) {
			gap = true;
			continue;
		}
		if (block !== glyph.block || gap) text += "\n";
		block = glyph.block;
		gap = false;
		text += glyph.ch;
	}
	return text.replace(/[ \t]+/g, " ").trim();
}
export function position(
	canvas: HTMLCanvasElement,
	clientX: number,
	clientY: number,
) {
	const box = canvas.getBoundingClientRect();
	return {
		x: Math.max(
			0,
			Math.min(
				canvas.width,
				Math.round(((clientX - box.left) * canvas.width) / box.width),
			),
		),
		y: Math.max(
			0,
			Math.min(
				canvas.height,
				Math.round(((clientY - box.top) * canvas.height) / box.height),
			),
		),
	};
}
export function paintMarks(
	output: HTMLCanvasElement,
	source: HTMLCanvasElement,
	area: Rect | undefined,
	marks: Mark[],
	pending?: Mark,
) {
	const crop = area ?? {
		x: 0,
		y: 0,
		width: source.width,
		height: source.height,
	};
	output.width = crop.width;
	output.height = crop.height;
	const ctx = output.getContext("2d");
	if (!ctx) return;
	ctx.drawImage(
		source,
		crop.x,
		crop.y,
		crop.width,
		crop.height,
		0,
		0,
		crop.width,
		crop.height,
	);
	if (!area && pending) {
		const r = bounds(pending);
		ctx.fillStyle = "#0a182877";
		ctx.beginPath();
		ctx.rect(0, 0, crop.width, crop.height);
		ctx.rect(r.x, r.y, r.width, r.height);
		ctx.fill("evenodd");
	}
	ctx.lineWidth = Math.max(2, Math.min(7, Math.round(source.width / 310)));
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.strokeStyle = area ? "#ed3b25" : "#1472ef";
	for (const mark of pending ? [...marks, pending] : marks) {
		const { from, to } = mark,
			rect = bounds(mark);
		ctx.beginPath();
		if (mark.kind === "box") ctx.rect(rect.x, rect.y, rect.width, rect.height);
		else {
			const angle = Math.atan2(to.y - from.y, to.x - from.x);
			const head = Math.min(
				Math.hypot(rect.width, rect.height) * 0.45,
				ctx.lineWidth * 5,
			);
			ctx.moveTo(from.x, from.y);
			ctx.lineTo(to.x, to.y);
			for (const sign of [1, -1]) {
				ctx.moveTo(to.x, to.y);
				ctx.lineTo(
					to.x - head * Math.cos(angle + sign * 0.5),
					to.y - head * Math.sin(angle + sign * 0.5),
				);
			}
		}
		ctx.stroke();
	}
}
export async function sourceCanvas(ref: Reference) {
	if (!ref.image) return;
	const raw = atob(ref.image);
	const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
	const bitmap = await createImageBitmap(
		new Blob([bytes], { type: "image/jpeg" }),
	);
	try {
		const canvas = document.createElement("canvas");
		canvas.width = ref.width;
		canvas.height = ref.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("canvas");
		ctx.drawImage(bitmap, 0, 0);
		ctx.fillStyle = "#777";
		for (const mask of ref.masks)
			ctx.fillRect(mask.x - 4, mask.y - 4, mask.width + 8, mask.height + 8);
		return canvas;
	} finally {
		bitmap.close();
	}
}
