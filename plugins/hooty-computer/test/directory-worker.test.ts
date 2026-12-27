import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { directory, type Transport } from "../host/catalog.ts";
import { runtime } from "../host/runtime.ts";
import { pilot as tool } from "./agent-choice.ts";
import { pilotFixture } from "./setup.ts";

it("real Worker: per-intent desktop lookup, no metadata spill and no fallback after refusal", async (t) => {
		const plugin = pilotFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("directory", context),
		);
		assert.ok(desk);
		const name = `Example ${randomUUID()}`;
		const id = "b".repeat(64);
		let lookups = 0,
			prompts = 0;
		desk.bindDirectory({
			dispose() {},
			async lookup({ intent, query }) {
				assert.equal(intent, "spreadsheet");
				assert.equal(query, undefined);
				lookups++;
				return {
					status: "listed",
					entries: [
						{
							name,
							key: { identity: id, intent, query: name },
							verify() {},
							async authorize() {
								prompts++;
								return { status: "declined" };
							},
						},
					],
				};
			},
		});
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code =
				tool +
				`const list=await ask({op:'candidates',intent:'spreadsheet'});const row=list.candidates?.[0];if(!row)return list.status;
 const refused=await ask({op:'open',candidate:row.candidate,reason:'检查空白表格。'});
 const other=await ask({op:'candidates',intent:'text'});return JSON.stringify([Object.keys(row).sort(),refused.status,other.status]);`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			assert.equal((await h.ask("检查一个表格窗口", context)).status, "done");
			const result = h.results().at(-1);
			assert.ok(result);
			assert.equal(result.isError, false, result.text.slice(0, 160));
			assert.ok(!result.text.includes(id));
			assert.deepEqual(
				JSON.parse(result.text.trimEnd().split("\n").at(-1) ?? ""),
				[["candidate", "name"], "declined", "stopped"],
			);
			assert.deepEqual(
				[lookups, prompts, h.errors, server.errors],
				[1, 1, [], []],
			);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("real Worker through the desktop directory: the local acknowledgement is terminal, never a delivery guarantee", async (t) => {
		const plugin = pilotFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("directory", context),
		);
		assert.ok(desk);
		const owner = "a".repeat(64),
			identity = "f".repeat(64),
			name = "Offline Example";
		const log: string[] = [];
		let response = "";
		const source: Transport = {
			verify() {},
			dispose() {},
			async open() {
				const ref = randomUUID(),
					snapshot = randomUUID(),
					window = randomUUID();
				let closed = false;
				return {
					get closed() {
						return closed;
					},
					close() {
						closed = true;
					},
					async send(cmd) {
						assert.equal(closed, false);
						log.push(cmd.op);
						switch (cmd.op) {
							case "discover":
								assert.deepEqual(cmd, {
									op: "discover",
									intent: "named",
									query: name,
									owner,
								});
								return { status: "catalog", entries: [{ name, identity }] };
							case "authorize":
								assert.equal(cmd.slot, identity);
								return { status: "granted" };
							case "connect":
								assert.equal(cmd.slot, identity);
								return { status: "connected" };
							case "windows":
								return {
									status: "listed",
									windows: [
										{ ref: window, width: 480, height: 300, minimized: false },
									],
								};
							case "effect":
								assert.deepEqual(cmd, {
									op: "effect",
									operation: "send",
									window,
								});
								return { status: "effect", operation: "send", ref, snapshot };
							case "commitEffect":
								assert.deepEqual(cmd, {
									op: "commitEffect",
									operation: "send",
									ref,
									snapshot,
								});
								if (response === "EOF") throw Error("lost reply");
								return { status: response };
							default:
								throw Error("unexpected request");
						}
					},
				};
			},
		};
		desk.bindDirectory(directory(source, () => owner));
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code =
				tool +
				`const lookup=await ask({op:'candidates',intent:'named',query:'Offline Example'});
    if(lookup.status!=='listed')return lookup.status;
    const open=await ask({op:'open',candidate:lookup.candidates[0].candidate,reason:'核对离线测试表单。'});
    if(open.status!=='opened')return open.status;
    const app=open.targets[0].app,window=open.nativeWindows[0].ref;
    const receipt=await ask({op:'effect',app,window,operation:'send'});
    if(receipt.status!=='effect')return receipt.status;
    const press=()=>ask({op:'commitEffect',app,snapshot:receipt.snapshot,ref:receipt.effect.ref,operation:'send'});
    const result=await press(),again=await press(),next=await ask({op:'candidates',intent:'text'});
    return JSON.stringify([Object.keys(receipt).sort(),Object.keys(receipt.effect).sort(), result.status,result.message,again.status,next.status]);`;
			for (const [given, expected, message] of [
				["interfaceConfirmed", "interfaceConfirmed", "没有独立验证"],
				["verified", "unknown", "不会自动重试"],
				["actionDeclined", "actionDeclined", "未执行"],
				["EOF", "unknown", "不会自动重试"],
				["stale", "interface_changed", "已改变"],
			] as const) {
				log.length = 0;
				response = given;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("done"),
				]);
				assert.equal(
					(await h.ask("仅使用离线模拟的敏感动作接口", context)).status,
					"done",
				);
				const result = h.results().at(-1);
				assert.ok(result);
				assert.equal(result.isError, false, result.text.slice(0, 220));
				assert.ok(
					!result.text.includes(identity) && !result.text.includes(owner),
				);
				assert.deepEqual(log, [
					"discover",
					"discover",
					"authorize",
					"connect",
					"windows",
					"effect",
					"commitEffect",
				]);
				const [keys, fields, outcome, note, again, next] = JSON.parse(
					result.text.trimEnd().split("\n").at(-1) ?? "",
				);
				assert.deepEqual(keys, ["effect", "snapshot", "status"]);
				assert.deepEqual(fields, ["operation", "ref"]);
				assert.deepEqual(
					[outcome, again, next],
					[expected, "stopped", "stopped"],
				);
				assert.ok(note.includes(message));
			}
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("real Worker: two indistinguishable existing windows, create then bind and write exclusively in the third", async (t) => {
		const plugin = pilotFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("desktop", context),
		);
		assert.ok(desk);
		const name = "Document Sample",
			old = [randomUUID(), randomUUID()],
			fresh = randomUUID(),
			menu = randomUUID(),
			command = randomUUID(),
			snapshot = randomUUID(),
			ref = randomUUID();
		const steps: string[] = [];
		let writes = 0;
		desk.bindDirectory({
			dispose() {},
			async lookup({ intent }) {
				assert.equal(intent, "text");
				return {
					status: "listed",
					entries: [
						{
							name,
							verify() {},
							key: { intent, identity: "e".repeat(64), query: name },
							async authorize() {
								return {
									status: "granted",
									port: {
										close() {},
										async send(q) {
											steps.push(q.op);
											switch (q.op) {
												case "windows":
													return {
														status: "listed",
														windows: old.map((ref) => ({
															ref,
															width: 480,
															height: 300,
															minimized: false,
														})),
													};
												case "menu":
													return {
														status: "menu",
														snapshot: menu,
														commands: [
															{
																ref: command,
																operation: "newDocument",
																label: "新建空白文稿",
															},
														],
													};
												case "newDocument":
													assert.deepEqual(q, {
														op: "newDocument",
														ref: command,
														snapshot: menu,
													});
													return { status: "verified", windowRef: fresh };
												case "observe":
													assert.equal(q.window, fresh);
													return {
														status: "observed",
														view: {
															window: fresh,
															snapshot: writes ? randomUUID() : snapshot,
															nodes: [
																{ parent: -1, role: "window" },
																{
																	parent: 0,
																	role: "textArea",
																	enabled: true,
																	...(writes
																		? { empty: false }
																		: { empty: true, ref, operation: "fill" }),
																},
															],
														},
													};
												case "fill":
													assert.deepEqual(q, {
														op: "fill",
														ref,
														snapshot,
														text: "离线草稿",
													});
													writes++;
													return { status: "verified" };
												default:
													throw Error("unexpected target or command");
											}
										},
									},
								};
							},
						},
					],
				};
			},
		});
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code = `${tool}
    const list=await ask({op:'candidates',intent:'text'});
    if(list.candidates?.length!==1)return list.status;
    const opened=await ask({op:'open',candidate:list.candidates[0].candidate,reason:'在全新空白测试文稿中填写一句话。'});
    const app=opened.targets?.[0]?.app;if(!app||opened.nativeWindows?.length!==2)return opened.status;
    const offered=await ask({op:'menu',app});if(offered.commands?.length!==1)return offered.status;
    const created=await ask({op:'newDocument',app,ref:offered.commands[0].ref,snapshot:offered.snapshot});
    if(!created.windowRef||created.status!=='verified')return 'missing-window';
    const window=created.windowRef;
    const match=await ask({op:'find',window,app,role:'textArea',operation:'fill'});if(!match.match)return match.status;
    const sent=await ask({op:'fill',app,ref:match.match.ref,snapshot:match.snapshot,text:'离线草稿'});if(sent.status!=='verified')return sent.status;
    const view=await ask({op:'observe',window,app});return view.surface?.nodes.some(n=>n.role==='textArea'&&n.empty===false)?'new-window-verified':'unavailable';`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			assert.equal(
				(
					await h.ask(
						"仅使用合成编辑器，在新文稿里输入离线草稿，不改两个原窗口。",
						context,
					)
				).status,
				"done",
			);
			const result = h.results().at(-1);
			assert.ok(result);
			assert.equal(result.isError, false, result.text.slice(0, 180));
			assert.equal(
				result.text.trimEnd().split("\n").at(-1),
				"new-window-verified",
			);
			assert.deepEqual(steps, [
				"windows",
				"menu",
				"newDocument",
				"observe",
				"fill",
				"observe",
			]);
			assert.equal(writes, 1);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
