import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	testHarness,
	testServer,
	TEST_MODEL_PROVIDER,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { scopeOf } from "../host/desk.ts";
import { runtime } from "../host/runtime.ts";
import { install, legacyFixture, pilotFixture } from "./setup.ts";

it("Pi server → real session worker → four code mode tools → AppKit, including grant refusal and verification", async (t) => {
	const plugin = legacyFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		install(server.dataDir);
		const desk = await until(
			await server.host.registry(runtime, context),
			(value) => value !== null,
			within("computer host", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const ask = async (code: string) => {
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage([fauxText("done")]),
				]);
				assert.equal(
					(await h.ask("仅操作本地测试文稿", context)).status,
					"done",
				);
				const r = h
					.results()
					.filter((r) => r.tool === "codemode")
					.at(-1);
				assert.ok(r);
				assert.equal(r.isError, false, r.text.slice(0, 600));
				return r.text;
			};
			desk.owner(scope, { op: "edit", revision: 0, text: "草稿" });
			const denied = await ask(
				"return await tools.hooty__computer__tools__observe({})",
			);
			assert.match(denied, /needs_grant/);
			assert.doesNotMatch(denied, /草稿/);
			assert.equal(desk.owner(scope, { op: "enable" }), "ok");
			const reply =
				await ask(`const status=await tools.hooty__computer__tools__status({});
    const before=await tools.hooty__computer__tools__observe({});
    const write=await tools.hooty__computer__tools__act({snapshot:before.snapshot,action:{kind:'append',text:' 🦉'}});
    const after=await tools.hooty__computer__tools__observe({});
    const manual=await tools.hooty__computer__tools__request_user({reason:'请检查'});
    const blocked=await tools.hooty__computer__tools__observe({});
    return [status.status,write.status,after.text,manual.status,blocked.status]`);
			for (const part of [
				"ready",
				"verified",
				"草稿 🦉",
				"needs_user",
				"stopped",
			])
				assert.ok(reply.includes(part), reply);
			assert.equal(desk.view(scope).text, "草稿 🦉");
			assert.match(
				await ask("return await tools.hooty__computer__tools__observe({})"),
				/草稿 🦉/,
			);
			// Drive the same server method the local panel uses while a real worker awaits a decision.
			const overwrite = `const view=await tools.hooty__computer__tools__observe({});
    return await tools.hooty__computer__tools__act({snapshot:view.snapshot,action:{kind:'replace',text:'新草稿'}});`;
			for (const decision of ["stop", "approve"] as const) {
				const review = Promise.withResolvers<string>();
				const off = desk.watch(() => {
					const pending = desk.view(scope).review;
					if (pending) review.resolve(pending.id);
				});
				const attempt = ask(overwrite);
				const id = await Promise.race([
					review.promise,
					attempt.then((result) => {
						throw new Error("Unexpectedly finished before review: " + result);
					}),
				]);
				off();
				assert.equal(desk.view(scope).text, "草稿 🦉");
				if (decision === "stop") desk.owner(scope, { op: "stop" });
				else
					assert.equal(
						desk.owner(scope, { op: "decide", id, approve: true }),
						"approved",
					);
				assert.match(
					await attempt,
					decision === "stop" ? /stopped/ : /verified/,
				);
				assert.equal(
					desk.owner(scope, { op: "decide", id, approve: true }),
					"stale",
				);
				assert.equal(
					desk.view(scope).text,
					decision === "stop" ? "草稿 🦉" : "新草稿",
				);
			}
			assert.deepEqual([server.errors, h.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("native Worker: register an unknown synthetic layout at runtime; match only a unique, current control", async (t) => {
		const plugin = pilotFixture(t);
	const { randomUUID } = await import("node:crypto");
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(value) => !!value,
			within("native desk", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const label = "表单 " + randomUUID();
			const name = "隔离测试 " + randomUUID();
			const window = randomUUID();
			let issued: string | undefined;
			const writes: string[] = [];
			const id = desk.registerNative(
				name,
				() => ({
					close() {},
					async send(cmd) {
						if (cmd.op === "windows")
							return {
								status: "listed",
								windows: [
									{ ref: window, width: 640, height: 320, minimized: false },
								],
							};
						if (cmd.op === "observe") {
							const field = {
								parent: 0,
								role: "textField",
								enabled: true,
								empty: true,
								operation: "fill",
							};
							issued = randomUUID();
							const controls = [
								{ ...field, ref: issued, label },
								{ ...field, ref: randomUUID(), label: label + " shadow" },
							];
							if (Math.random() < 0.5) controls.reverse();
							return {
								status: "observed",
								view: {
									window,
									snapshot: randomUUID(),
									nodes: [{ parent: -1, role: "window" }, ...controls],
								},
							};
						}
						if (cmd.op !== "fill" || cmd.ref !== issued)
							throw Error("wrong control");
						writes.push(cmd.text);
						return { status: "verified" };
					},
				}),
				undefined,
				async (target) => {
					assert.equal(target, name);
					return { status: "granted" };
				},
			);
			const code = `
            const ask=request=>tools.hooty__computer__tools__pilot({request});
            const {candidates}=await ask({op:'candidates'});
            if(candidates.length!==1||candidates[0].app)return 'unexpected candidate';
            const opened=await ask({op:'open',candidate:candidates[0].candidate,reason:'在唯一的空白测试字段中试填文字'});
            if(opened.targets?.length!==1)return 'unexpected grant';
            const [{app}]=opened.targets;
            const [{ref:window}]=opened.nativeWindows;
            const q={op:'find',app,window,operation:'fill'};
            const many=await ask(q);
            if(many.status!=='ambiguous'||many.snapshot||many.match)return 'guessed';
            const exact=await ask({...q,label:${JSON.stringify(label)}});
            if(exact.surface||!exact.match||!exact.snapshot)return 'unexpected match';
            const sent=await ask({op:'fill',app,snapshot:exact.snapshot,ref:exact.match.ref,text:'测试'});
            return [many.status,exact.status,sent.status].join('/');`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("done")]),
			]);
			assert.equal((await h.ask("仅测试合成控件", context)).status, "done");
			const result = h
				.results()
				.filter((r) => r.tool === "codemode")
				.at(-1);
			assert.ok(result);
			assert.equal(result.isError, false, result.text.slice(0, 350));
			assert.match(result.text, /ambiguous\/found\/verified/);
			assert.equal(desk.view(scope).nativeApps?.[0]?.app, id);
			assert.deepEqual(writes, ["测试"]);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("native use: model receives candidates before asking, waits for the decision, then uses only its grant", async (t) => {
		const plugin = pilotFixture(t);
	const { writingTrial } = await import("./native-trial.ts");
	const { randomUUID } = await import("node:crypto");
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(v) => !!v,
			within("native trial", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const start = writingTrial(h);
			const wrong = () => {
				throw Error("unselected target opened");
			};
			desk.registerNative("图片 " + randomUUID(), wrong);
			const title = "文稿编辑 " + randomUUID();
			let opens = 0,
				writes = 0;
			const window = randomUUID();
			let decisions = 0;
			const app = desk.registerNative(
				title,
				() => {
					opens++;
					return {
						close() {},
						async send(command) {
							if (command.op === "windows")
								return {
									status: "listed",
									windows: [
										{ ref: window, width: 320, height: 480, minimized: false },
									],
								};
							if (command.op === "observe")
								return {
									status: "observed",
									view: {
										window,
										snapshot: randomUUID(),
										nodes: [
											{ role: "window", parent: -1 },
											{
												role: "textArea",
												parent: 0,
												empty: !writes,
												...(!writes
													? { operation: "fill", ref: randomUUID() }
													: {}),
											},
										],
									},
								};
							assert.equal(command.op, "fill");
							writes++;
							return { status: "verified" };
						},
					};
				},
				undefined,
				async (name, reason) => {
					assert.equal(name, title);
					assert.match(reason, decisions === 1 ? /请选「拒绝」/ : /试填/);
					assert.equal(opens, 0);
					const previous = h.results().at(-1)!;
					assert.ok(!previous.text.includes(app));
					const list = JSON.parse(
						previous.text.trimEnd().split("\n").at(-1)!,
					).candidates;
					assert.equal(list.length, 2);
					for (const row of list)
						assert.deepEqual(Object.keys(row).sort(), ["candidate", "name"]);
					decisions++;
					return { status: decisions === 3 ? "granted" : "declined" };
				},
			);
			const declined = start();
			assert.equal(await start(), "busy");
			assert.equal(await declined, "declined");
			assert.deepEqual([opens, writes, decisions], [0, 0, 1]);
			assert.equal(await writingTrial(h, true)(), "declined");
			assert.equal(desk.view(scope).allowed, false);
			assert.deepEqual([opens, writes, decisions], [0, 0, 2]);
			assert.equal(await start(), "verified");
			assert.equal(await writingTrial(h, true)(), "inspected");
			assert.equal(await start(), "occupied");
			assert.deepEqual([opens, writes, decisions], [1, 1, 3]);
			assert.equal(desk.owner(scope, { op: "revoke_native", app }), "ok");
			desk.registerNative("第二个编辑器 " + randomUUID(), wrong);
			assert.equal(await start(), "ambiguous");
			assert.deepEqual([opens, writes, decisions], [1, 1, 3]);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
it("human trial runner: a missing OS permission stops the turn; only a new, explicit resume prompts the same target", async (t) => {
		const plugin = pilotFixture(t);
	const { writingTrial } = await import("./native-trial.ts");
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(v) => !!v,
			within("native host", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const start = writingTrial(h);
			assert.equal(await start(), "host_unavailable");
			assert.match(
				h.results().at(-1)!.text,
				/尚未连接可验证身份的 Hooty Computer 宿主.*未访问应用.*不要给终端或 Node 授权/,
			);
			let prompts = 0,
				opens = 0;
			const tokens = new Set<string>();
			const wrong = () => {
				opens++;
				throw Error("must not open");
			};
			desk.registerNative("隔离编辑器", wrong, undefined, async () => {
				const result = JSON.parse(
					h.results().at(-1)!.text.trimEnd().split("\n").at(-1)!,
				);
				assert.equal(result.candidates.length, 1);
				tokens.add(result.candidates[0].candidate);
				return {
					status: ++prompts === 1 ? "missing_system_permission" : "declined",
				};
			});
			assert.equal(await start(), "missing_system_permission");
			assert.match(h.results().at(-1)!.text, /尚未确认 Mac 辅助功能权限/);
			assert.deepEqual([prompts, opens], [1, 0]);
			desk.registerNative("其他编辑器", wrong);
			assert.equal(await start(true), "declined");
			assert.match(h.results().at(-1)!.text, /不会改用其他应用重试/);
			assert.equal(await start(true), "no_checkpoint");
			assert.deepEqual([tokens.size, prompts, opens], [2, 2, 0]);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
