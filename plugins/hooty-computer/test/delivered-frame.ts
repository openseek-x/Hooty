import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

// Verify the image block in the scripted model's *next request*, not just the
// structured value in the worker. No PNG bytes in assertion messages or files.
export function deliveredFrame(
	image: { mimeType: string; data: string },
	width: number,
	fieldWidth: number,
) {
	assert.ok(image.mimeType === "image/png");
	const png = Buffer.from(image.data, "base64");
	assert.ok(png.length > 57 && png.length <= 65536);
	assert.ok(png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a");
	assert.ok(
		png.toString("ascii", 12, 16) === "IHDR" && png.readUInt32BE(16) === width,
	);
	const height = png.readUInt32BE(20);
	assert.ok(
		height >= 222 &&
			height <= 768 &&
			png.subarray(24, 29).toString("hex") === "0802000000",
	);
	// Only the single IDAT of the rebuilt RGB8 image may sit between IHDR/IEND.
	assert.ok(
		png.toString("ascii", 37, 41) === "IDAT" &&
			png.readUInt32BE(33) === png.length - 57 &&
			png.toString("ascii", png.length - 8, png.length - 4) === "IEND",
	);
	const stride = width * 3 + 1;
	const pixels = inflateSync(png.subarray(41, -16), {
		maxOutputLength: height * stride,
	});
	assert.equal(pixels.length, height * stride);
	// Independent constants from the fixture's NSRect (16,44,*,25); the native
	// field grows with the window, the hidden rehearsal field stays fixed.
	let visible = 0;
	for (let y = 0; y < height; y++) {
		assert.ok(pixels[y * stride] === 0);
		for (let x = 0; x < width; x++) {
			const rgb = pixels.readUIntBE(y * stride + 1 + 3 * x, 3);
			if (
				x >= 16 &&
				x < 16 + fieldWidth &&
				y >= height - 69 &&
				y < height - 44
			) {
				if (rgb !== 0x2b303d)
					assert.fail("Expected a fully masked body at model boundary");
			} else if (y < height - 222) {
				if (rgb !== 0xebedf2)
					assert.fail("Window chrome present at model boundary");
			} else if (rgb !== 0xebedf2) visible++;
		}
	}
	assert.ok(
		visible > 50,
		"Expected actual non-editable controls, not a blank image",
	);
}
