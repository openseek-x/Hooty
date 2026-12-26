// Run only with the signed copy's Node, in smoke-app.sh's throwaway HOME. Compile the actual packaged Host entry
// (not this checkout's source); Node doesn't strip TS under node_modules. No WebDriver, HTTP or debug socket.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const copy = resolve(dirname(process.execPath), "../..");
const modules = join(copy, "pi-roam/node_modules");
const entry = join(
	modules,
	"@earendil-works/pi-roam/plugins/hooty-browser/host/chromium.ts",
);
const require = createRequire(entry);
const esbuild = require("esbuild");
const work = await mkdtemp(join(tmpdir(), "hooty-smoke-"));
try {
	const outfile = join(work, "chromium.mjs");
	await esbuild.build({
		entryPoints: [entry],
		platform: "node",
		format: "esm",
		bundle: true,
		outfile,
	});
	const { findChromium, launchChromium, stopChromium } = await import(
		pathToFileURL(outfile).href
	);
	const executable = findChromium();
	assert.equal(executable, join(copy, "chromium/chrome-headless-shell"));
	// Even existing paths that override source builds must not divert a packaged engine.
	process.env.HOOTY_CHROMIUM_BIN = process.execPath;
	assert.equal(findChromium(), executable);
	delete process.env.HOOTY_CHROMIUM_BIN;
	const {
		process: child,
		cdp,
		version,
	} = await launchChromium({
		executable,
		userDataDir: join(work, "profile"),
		downloadsDir: join(work, "quarantine"),
	});
	try {
		const { targetId } = await cdp.send("Target.createTarget", {
			url: "about:blank",
		});
		const { sessionId } = await cdp.send("Target.attachToTarget", {
			targetId,
			flatten: true,
		});
		const send = (method, params = {}) => cdp.send(method, params, sessionId);
		await send("Page.enable");
		const ready = new Promise((resolve) => {
			const off = cdp.onEvent((event) => {
				if (
					event.method === "Page.loadEventFired" &&
					event.sessionId === sessionId
				) {
					off();
					resolve();
				}
			});
		});
		const html =
			'<meta charset=utf-8><title>Hooty</title><button style="width:160px;height:80px" onclick="this.textContent=\'已点击\'">继续</button>';
		await send("Page.navigate", {
			url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
		});
		await ready;
		const { frameTree } = await send("Page.getFrameTree");
		const { executionContextId: contextId } = await send(
			"Page.createIsolatedWorld",
			{ frameId: frameTree.frame.id, worldName: "hooty-browser" },
		);
		const text = async () =>
			(
				await send("Runtime.evaluate", {
					expression: "document.body.innerText",
					returnByValue: true,
					contextId,
				})
			).result.value;
		assert.equal(await text(), "继续");
		for (const type of ["mousePressed", "mouseReleased"])
			await send("Input.dispatchMouseEvent", {
				type,
				x: 40,
				y: 40,
				button: "left",
				clickCount: 1,
			});
		assert.equal(await text(), "已点击");
		const { data } = await send("Page.captureScreenshot", { format: "jpeg" });
		const jpeg = Buffer.from(data, "base64");
		assert.equal(jpeg.readUInt16BE(0), 0xffd8);
		assert.ok(jpeg.length > 500);
		console.log(
			`smoke: bundled ${version}, isolated DOM, click, ${jpeg.length} bytes of JPEG`,
		);
	} finally {
		await stopChromium(child);
	}
} finally {
	esbuild.stop();
	await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
