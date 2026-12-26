import { monitor } from "./monitor.ts";
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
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
	ROOT_CONVERSATION_ID,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { Desk, scopeOf } from "../host/desk.ts";
import { Bridge } from "../host/bridge.ts";
import { runtime } from "../host/runtime.ts";
import { legacyFixture, temporary } from "./setup.ts";
import { installPilot } from "./pilot-setup.ts";

const lab = "boop-lab";
const ax = process.env.HOOTY_COMPUTER_APPS_TEST === "apps-ax-test";
function isolated(t: TestContext) {
	const dir = temporary(t);
	installPilot(dir, "apps");
	return dir;
}
it("app catalog: permission before discovery, signed metadata only, no inherited grants or generic launch", async (t) => {
	const dir = isolated(t);
	const desk = new Desk(dir);
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "trial");
	const find = (run: string, app: "textedit" | "boop" | "boop-lab") =>
		desk.invoke(scope, run, { op: "discover", app });
	assert.equal(desk.view(scope).mode, "apps");
	assert.ok(desk.begin(scope, "first"));
	assert.equal(desk.owner(scope, { op: "enable" }), "unsupported");
	assert.deepEqual(await find("first", "textedit"), {
		status: "needs_grant",
		app: "textedit",
	});
	assert.equal(desk.owner(scope, { op: "grant_app", app: "textedit" }), "ok");
	assert.deepEqual(await find("first", "textedit"), {
		status: "detected",
		app: "textedit",
	});
	assert.deepEqual(await find("first", "boop"), {
		status: "needs_grant",
		app: "boop",
	});
	assert.equal(
		(
			await desk.invoke(scope, "first", {
				op: "launch",
				app: "textedit" as never,
			})
		).status,
		"unsupported",
	);
	assert.equal(
		(await desk.invoke(scope, "first", { op: "observe" })).status,
		"unsupported",
	);
	assert.equal((await find("first", lab)).status, "needs_grant");
	assert.equal(desk.owner(scope, { op: "grant_app", app: lab }), "ok");
	assert.equal(
		(await desk.invoke(scope, "first", { op: "launch", app: lab })).status,
		"discover_first",
	);
	assert.equal(desk.owner(scope, { op: "revoke_app", app: "textedit" }), "ok");
	assert.ok(desk.begin(scope, "second"));
	assert.equal((await find("second", "textedit")).status, "needs_grant");
	assert.deepEqual(await find("second", lab), {
		app: lab,
		status: "launchable",
	});
	assert.equal(
		(await desk.invoke(scope, "second", { op: "editor", app: lab })).status,
		"launch_first",
	);
	assert.equal(
		desk.owner(scope, { op: "grant_app", app: "com.apple.Safari" as never }),
		"unavailable",
	);
	desk.revoke();
	assert.ok(
		desk
			.view(scope)
			.applications?.every((r) => !r.granted && r.state === "unchecked"),
	);
});

it("native channel: prohibited targets, cross-application swaps and fixture operations refused", async (t) => {
	const bridge = new Bridge(isolated(t), 9000, "apps");
	t.after(() => bridge.close());
	const status = await bridge.send({ op: "preflight", app: lab });
	t.diagnostic("AX: " + status.status);
	assert.ok(
		["appGrantRequired", "missingSystemPermission"].includes(status.status),
	);
	if (ax) assert.equal(status.status, "appGrantRequired");
	for (const app of [
		"com.apple.Safari",
		"hooty.browser",
		"local.hooty.ComputerPilot",
		"../Boop.app",
	])
		assert.deepEqual(await bridge.send({ op: "discover", app: app as never }), {
			status: "outOfScope",
		});
	assert.equal(
		(await bridge.send({ op: "launch", app: lab })).status,
		"outOfScope",
	);
	assert.equal(
		(await bridge.send({ op: "discover", app: "textedit" })).status,
		"detected",
	);
	assert.equal(
		(await bridge.send({ op: "launch", app: lab })).status,
		"outOfScope",
	);
	assert.equal(
		(await bridge.send({ op: "preflight", app: lab })).status,
		"outOfScope",
	);
	assert.equal(
		(
			await bridge.send({
				op: "discover",
				app: "textedit",
				path: "/tmp",
			} as never)
		).status,
		"outOfScope",
	);
	assert.equal(
		(await bridge.send({ op: "launch", app: "textedit" as never })).status,
		"outOfScope",
	);
	assert.equal(
		(await bridge.send({ op: "attach", mode: "ax", target: "draft-a" })).status,
		"outOfScope",
	);
});

it(`private Pi worker: explicit discovery, isolated Boop launch, reuse and ${ax ? "AX fill" : "permission boundary"}`, async (t) => {
	const plugin = legacyFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		installPilot(server.dataDir, "apps");
		const desk = await until(
			await server.host.registry(runtime, context),
			(value) => !!value,
			within("application service", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const ask = async (code: string) => {
				const js = `const app='boop-lab', find=()=>tools.hooty__computer__tools__discover({app}), launch=()=>tools.hooty__computer__tools__launch({app}), read=()=>tools.hooty__computer__tools__editor({app}), fill=(snapshot,text)=>tools.hooty__computer__tools__fill({app,snapshot,text});${code}`;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code: js })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage([fauxText("done")]),
				]);
				assert.equal(
					(await h.ask("仅验证独立 Boop 离线测试副本", context)).status,
					"done",
				);
				const result = h
					.results()
					.filter((r) => r.tool === "codemode")
					.at(-1);
				assert.ok(result);
				assert.ok(
					!result.text.includes("/Users/") && !result.text.includes("iVBOR"),
				);
				assert.equal(result.isError, false, result.text.slice(0, 220));
				return result.text;
			};
			assert.match(await ask("return (await find()).status"), /needs_grant/);
			assert.match(await ask("return (await launch()).status"), /needs_grant/);
			assert.equal(desk.owner(scope, { op: "grant_app", app: lab }), "ok");
			assert.match(await ask("return (await find()).status"), /launchable/);
			assert.match(await ask("return (await read()).status"), /launch_first/);
			const finish = await monitor(t, "ax");
			assert.match(await ask("return (await launch()).status"), /\blaunched\b/);
			assert.match(
				await ask("return (await launch()).status"),
				/already_running/,
			);
			assert.match(
				await ask("return (await find()).status"),
				/already_running/,
			);
			const contender = new Bridge(server.dataDir, 9000, "apps");
			try {
				assert.equal(
					(await contender.send({ op: "discover", app: lab })).status,
					"launchable",
				);
				assert.equal(
					(await contender.send({ op: "launch", app: lab })).status,
					"busy",
				);
			} finally {
				contender.close();
			}
			t.diagnostic(
				"Boop Offline: new process bound, second launch reused the same identity",
			);
			if (ax) {
				const alternate = scopeOf("owner", "another-conversation");
				assert.ok(desk.begin(alternate, "other"));
				assert.deepEqual(
					await desk.invoke(alternate, "other", { op: "editor", app: lab }),
					{ status: "busy" },
				);
				desk.end(alternate, "other");
				assert.match(
					await ask(`const a=await read(); if (!a.snapshot || a.text!=="") return "before:"+a.status;
                    const b=await read(); if (!b.snapshot || a.snapshot===b.snapshot) return "refresh:"+b.status;
                    const old=await fill(a.snapshot,"never"); return old.status==="stale"?"superseded":"bad:"+old.status`),
					/superseded/,
				);
				t.diagnostic(
					"AXTextArea: second observation invalidated the first; unrelated scope refused",
				);
				// A later turn must survive deferred AppKit window-chrome updates.
				await new Promise((resolve) => setTimeout(resolve, 600));
				const checks =
					await ask(`const v=await read();if(!v.snapshot||v.text!==''||!v.editor?.canFill)return 'before:'+v.status;
      const message='Hooty · 离线测试 🦉 e\\u0301\\n第二行';const sent=await fill(v.snapshot,message);if(sent.status!=='verified')return 'fill:'+sent.status;
      const old=await fill(v.snapshot,'duplicate');if(old.status!=='stale')return 'replay:'+old.status;
      const after=await read();return after.status==='observed'&&after.text===message&&!after.snapshot&&!after.editor.canFill?'exact-verified':'after:'+after.status`);
				assert.match(checks, /exact-verified/);
				await new Promise((resolve) => setTimeout(resolve, 600));
				assert.match(
					await ask(
						`const after=await read();return after.status==='observed'&&after.text==='Hooty · 离线测试 🦉 e\\u0301\\n第二行'&&!after.snapshot&&!after.editor.canFill?'nonempty-locked':'later:'+after.status`,
					),
					/nonempty-locked/,
				);
				t.diagnostic(
					"AXTextArea: exact multiline Unicode readback across turns; replay refused, nonempty editor locked",
				);
			} else {
				const probe = new Bridge(server.dataDir, 9000, "apps");
				try {
					const state = await probe.send({ op: "preflight", app: lab });
					if (state.status === "missingSystemPermission")
						assert.match(
							await ask("return (await read()).status"),
							/missing_system_permission/,
						);
					else assert.equal(state.status, "appGrantRequired");
				} finally {
					probe.close();
				}
			}
			assert.equal(desk.owner(scope, { op: "revoke_app", app: lab }), "ok");
			assert.match(await ask("return (await find()).status"), /needs_grant/);
			await finish();
			assert.deepEqual([server.errors, h.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("application stop / revoke discard in-flight discovery and never revive previous runs", async (t) => {
	const desk = new Desk(isolated(t));
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "stopped");
	desk.owner(scope, { op: "grant_app", app: lab });
	const original = Bridge.prototype.send;
	for (const op of ["stop", "revoke_app"] as const) {
		const ready = Promise.withResolvers<void>(),
			resume = Promise.withResolvers<void>();
		const send = t.mock.method(
			Bridge.prototype,
			"send",
			async function (this: Bridge, req: Parameters<Bridge["send"]>[0]) {
				assert.equal(req.op, "discover");
				const r = await original.call(this, req);
				ready.resolve();
				await resume.promise;
				return r;
			},
		);
		assert.ok(desk.begin(scope, op));
		const task = desk.invoke(scope, op, { op: "discover", app: lab });
		await Promise.race([
			ready.promise,
			task.then((r) => {
				throw Error(r.status);
			}),
		]);
		desk.owner(scope, op === "stop" ? { op } : { op, app: lab });
		resume.resolve();
		assert.deepEqual(await task, { status: "stopped" });
		assert.equal(desk.view(scope).allowed, op === "stop");
		assert.equal(desk.view(scope).applications?.[0].state, "unchecked");
		assert.equal(
			(await desk.invoke(scope, op, { op: "launch", app: lab })).status,
			"stopped",
		);
		send.mock.restore();
	}
});

it("protocol injection only: a filled editor cannot issue new credentials or expose mismatched data", async (t) => {
	const desk = new Desk(isolated(t));
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "injection");
	desk.owner(scope, { op: "grant_app", app: lab });
	desk.begin(scope, "trial");
	let calls = 0;
	t.mock.method(
		Bridge.prototype,
		"send",
		async (req: Parameters<Bridge["send"]>[0]) => {
			switch (req.op) {
				case "discover":
					return { status: "launchable" };
				case "launch":
					return { status: "launched" };
				case "inspect":
					return calls === 0
						? {
								status: "observed",
								id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
								text: "",
							}
						: { status: "observed", text: "unexpected" };
				case "fill":
					calls++;
					return { status: "verified", text: req.text };
				default:
					throw Error("unexpected operation");
			}
		},
	);
	const invoke = (op: "discover" | "launch" | "editor") =>
		desk.invoke(scope, "trial", { op, app: lab });
	await invoke("discover");
	await invoke("launch");
	const blank = await invoke("editor");
	assert.ok(blank.snapshot);
	const fill = {
		op: "fill",
		app: lab,
		snapshot: blank.snapshot,
		text: "test",
	} as const;
	assert.equal((await desk.invoke(scope, "trial", fill)).status, "verified");
	assert.equal((await desk.invoke(scope, "trial", fill)).status, "stale");
	assert.equal(calls, 1);
	assert.deepEqual(await invoke("editor"), { status: "unavailable" });
	assert.equal(desk.view(scope).text, "");
});

it("transport faults: launch and fill are never replayed, and a late observation is not released", async (t) => {
	const desk = new Desk(isolated(t));
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "faults");
	assert.equal(desk.owner(scope, { op: "grant_app", app: lab }), "ok");
	const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
	let launches = 0,
		fills = 0;
	let fail: "launch" | "fill" | "read" = "launch";
	const ready = Promise.withResolvers<void>(),
		resume = Promise.withResolvers<void>();
	t.mock.method(
		Bridge.prototype,
		"send",
		async (req: Parameters<Bridge["send"]>[0]) => {
			switch (req.op) {
				case "discover":
					return { status: "launchable" };
				case "launch":
					launches++;
					if (fail === "launch") throw Error("connection_lost");
					return { status: "launched" };
				case "inspect":
					if (fail === "read") {
						ready.resolve();
						await resume.promise;
					}
					return { status: "observed", text: "", id };
				case "fill":
					fills++;
					throw Error("connection_lost");
				default:
					throw Error("unexpected request");
			}
		},
	);
	for (const run of ["launch", "fill", "read"] as const) {
		fail = run;
		assert.ok(desk.begin(scope, run));
		const invoke = (op: "discover" | "launch" | "editor") =>
			desk.invoke(scope, run, { op, app: lab });
		assert.equal((await invoke("discover")).status, "launchable");
		const launched = await invoke("launch");
		if (run === "launch") {
			assert.equal(launched.status, "unknown");
			assert.equal((await invoke("launch")).status, "stopped");
		} else if (run === "fill") {
			assert.equal(launched.status, "launched");
			assert.equal((await invoke("editor")).snapshot, id);
			const action = {
				op: "fill",
				app: lab,
				snapshot: id,
				text: "临时测试",
			} as const;
			assert.equal((await desk.invoke(scope, run, action)).status, "unknown");
			assert.equal((await desk.invoke(scope, run, action)).status, "stopped");
		} else {
			const pending = invoke("editor");
			await Promise.race([
				ready.promise,
				pending.then((r) => {
					throw Error(r.status);
				}),
			]);
			assert.equal(
				(
					await desk.invoke(scope, run, {
						op: "request_user",
						reason: "本人处理",
					})
				).status,
				"needs_user",
			);
			resume.resolve();
			assert.deepEqual(await pending, { status: "stopped" });
		}
		assert.ok(!desk.view(scope).running);
		assert.ok(desk.view(scope).allowed);
		assert.equal(desk.view(scope).applications?.[0].state, "unchecked");
	}
	assert.equal(launches, 3);
	assert.equal(fills, 1);
});
