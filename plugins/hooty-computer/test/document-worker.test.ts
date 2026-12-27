import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { directory } from "../host/catalog.ts";
import {
	blocks,
	documentIssue,
	explain,
	mayResume,
} from "../host/interrupt.ts";
import { runtime } from "../host/runtime.ts";
import { pilotFixture } from "./setup.ts";

// A scripted Worker and simulated transport. The test never starts another
// application or the signed preview, requests a grant, or clicks a button.
it("real Worker: a bound empty document, fresh selection, exact one-shot fill and terminal readback", async (t) => {
		const plugin = pilotFixture(t);
	const { trial } = await import(
		new URL("../Lab/Preview/fill.mjs", import.meta.url).href
	);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("fill", context),
		);
		assert.ok(desk);
		const name = "TextEdit",
			identity = "d".repeat(64),
			calls: string[] = [];
		let mode = "";
		desk.bindDirectory(
			directory(
				{
					verify() {},
					dispose() {},
					async open() {
						let closed = false,
							filled = false,
							snapshot: string | undefined,
							ref: string | undefined;
						const win = randomUUID();
						return {
							get closed() {
								return closed;
							},
							close() {
								closed = true;
							},
							async send(q) {
								assert.ok(!closed);
								calls.push(q.op);
								if (q.op === "discover")
									return { status: "catalog", entries: [{ name, identity }] };
								if (q.op === "authorize") {
									assert.equal(
										q.reason,
										"仅在已打开的 Hooty 空白测试文稿内填写一行测试文字并回读，不执行保存。",
									);
									return {
										status: mode === "declined" ? "declined" : "granted",
									};
								}
								if (q.op === "connect") return { status: "connected" };
								if (q.op === "windows")
									return {
										status: "listed",
										windows: [
											{ ref: win, width: 732, height: 490, minimized: false },
											...(mode === "wrong_window"
												? [
														{
															ref: randomUUID(),
															width: 732,
															height: 490,
															minimized: false,
														},
													]
												: []),
										],
									};
								if (q.op === "observe") {
									assert.equal(q.window, win);
									if (
										mode === "labelUnavailable" ||
										mode === "documentHierarchy"
									)
										return { status: mode };
									if (mode === "interface_changed" && snapshot)
										return { status: "stale" };
									snapshot = randomUUID();
									ref = randomUUID();
									return {
										status: "observed",
										view: {
											window: win,
											snapshot,
											nodes: [
												{ role: "window", parent: -1 },
												{ parent: 0, role: "scrollArea" },
												{
													parent: 1,
													role: "textArea",
													empty: !filled,
													...(filled && mode !== "postcheck_failed"
														? {}
														: { operation: filled ? "replace" : "fill", ref }),
												},
											],
										},
									};
								}
								assert.equal(filled, false);
								assert.deepEqual(q, {
									op: "fill",
									text: "Hooty 后台写入测试 🦉",
									snapshot,
									ref,
								});
								if (mode === "actionDeclined") return { status: mode };
								if (mode === "unknown") throw Error("pipe lost");
								filled = true;
								return { status: "verified" };
							},
						};
					},
				},
				() => "b".repeat(64),
			),
		);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			for (mode of [
				"verified_fill",
				"wrong_window",
				"labelUnavailable",
				"documentHierarchy",
				"declined",
				"no_selection",
				"interface_changed",
				"actionDeclined",
				"unknown",
				"postcheck_failed",
			]) {
				const scratch = mkdtempSync(join(tmpdir(), "hp-mock."));
				const dir = join(scratch, "turn");
				let observed = false;
				const watch = setInterval(() => {
					if (observed || !existsSync(join(dir, "offer"))) return;
					observed = true;
					const offer = JSON.parse(readFileSync(join(dir, "offer"), "utf8"));
					assert.deepEqual(offer, {
						turn: offer.turn,
						role: "textArea",
						empty: true,
						operation: "fill",
					});
					writeFileSync(
						join(dir, "answer"),
						`fill ${mode === "no_selection" ? randomUUID() : offer.turn}\n`,
						{ flag: "wx", mode: 0o600 },
					);
				}, 30);
				calls.length = 0;
				try {
					const status = await trial(h, dir);
					assert.equal(status, mode);
					assert.equal(
						calls.filter((x) => x === "fill").length,
						[
							"actionDeclined",
							"verified_fill",
							"postcheck_failed",
							"unknown",
						].includes(mode)
							? 1
							: 0,
					);
					assert.equal(calls.filter((x) => x === "discover").length, 2);
					if (mode === "verified_fill")
						assert.deepEqual(calls, [
							"discover",
							"discover",
							"authorize",
							"connect",
							"windows",
							"observe",
							"observe",
							"fill",
							"observe",
						]);
					if (mode === "declined")
						assert.deepEqual(calls, ["discover", "discover", "authorize"]);
					assert.deepEqual(h.errors, []);
					assert.deepEqual(server.errors, []);
				} finally {
					clearInterval(watch);
					rmSync(scratch, { recursive: true });
				}
			}
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("document refusals are value-free and terminal, without a bookmark", () => {
	for (const key of [
		"documentIdentity",
		"documentHierarchy",
		"documentChildren",
		"documentRole",
		"documentLayout",
		"documentEditors",
		"documentReadOnly",
		"documentLabel",
		"documentNotEmpty",
		"documentValue",
	]) {
		assert.ok(
			blocks(key) && documentIssue(key) && !mayResume(key) && explain(key),
		);
	}
	for (const other of [
		"documentUnknown",
		"documentLayout:extra",
		"__proto__",
		"constructor",
	]) {
		assert.ok(!documentIssue(other));
		assert.equal(explain(other), undefined);
	}
});
