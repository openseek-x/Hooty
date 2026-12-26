import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { plugin } from "./setup.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
export async function monitor(t: TestContext, mode: "ax" | "rehearsal") {
	const watcher = spawn(
		"/usr/bin/xcrun",
		[
			"swift",
			join(plugin, "Lab/WatchPilot.swift"),
			...(mode === "ax" ? ["--quiet-start"] : []),
		],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	const lines = createInterface({ input: watcher.stdout })[
		Symbol.asyncIterator
	]();
	t.after(() => {
		watcher.stdin.end();
	});
	assert.equal((await lines.next()).value, "ready");
	return async () => {
		watcher.stdin.end();
		const result = (await lines.next()).value;
		assert.equal(typeof result, "string");
		t.diagnostic(result);
		assert.match(
			result,
			/^samples=\d+ appSwitch=(true|false) pointerChanged=(true|false) clipboardChanged=(true|false)$/,
		);
		assert.ok(Number(result.split(" ")[0].split("=")[1]) > 2);
		if (mode === "ax")
			assert.ok(
				!result.includes("true"),
				"Desktop changed; interference check inconclusive.",
			);
	};
}
