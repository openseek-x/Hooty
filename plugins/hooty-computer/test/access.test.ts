import { it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Desk, scopeOf } from "../host/desk.ts";
import type { Permission } from "../host/access.ts";
import type { NativeRequest } from "../contract.ts";

const scope = scopeOf("owner", "one"),
	other = scopeOf("owner", "two");
const reason = "在空白输入框里试填。";
function fixture(t: TestContext, timeout = 60000) {
	const dir = mkdtempSync(join(tmpdir(), "access-"));
	const desk = new Desk(dir, timeout);
	t.after(() => {
		desk.dispose();
		rmSync(dir, { recursive: true, force: true });
	});
	const state = {
		opens: 0,
		verifies: 0,
		changed: false,
		prompts: 0,
		aborts: 0,
		closed: 0,
	};
	const decision = Promise.withResolvers<Permission>();
	const name = "测试 " + randomUUID();
	const port = {
		close() {
			state.closed++;
		},
		async send() {
			return { status: "listed", windows: [] };
		},
	};
	const app = desk.registerNative(
		name,
		() => {
			state.opens++;
			return port;
		},
		() => {
			state.verifies++;
			if (state.changed) throw Error("replaced");
		},
		async (label, why, signal) => {
			assert.equal(label, name);
			assert.equal(why, reason);
			state.prompts++;
			signal.addEventListener("abort", () => state.aborts++, { once: true });
			return decision.promise;
		},
	);
	const b = desk.registerNative("其他工具", () => {
		throw Error("unexpected open");
	});
	const use = (request: NativeRequest, run = "r", key = scope) =>
		desk.invoke(key, run, { op: "native", request });
	const discover = async (run = "r") => {
		const result = await use({ op: "candidates", query: name }, run);
		const candidate = result.candidates?.[0].candidate;
		assert.ok(candidate);
		assert.deepEqual(result.candidates, [{ candidate, name }]);
		return candidate;
	};
	const open = (candidate: string, run = "r", key = scope) =>
		use({ op: "open", candidate, reason }, run, key);
	assert.ok(desk.begin(scope, "r"));
	assert.ok(desk.begin(other, "r"));
	return { desk, use, discover, open, app, b, name, decision, state, port };
}
it("discovery is silent; only an actual candidate open can wait for the bound local authority", async (t) => {
	const { desk, use, discover, open, app, b, name, decision, state } =
		fixture(t);
	const c = await discover();
	assert.notEqual(c, app);
	assert.deepEqual(desk.view(scope).nativeApps, []);
	for (const token of [app, b, c])
		assert.deepEqual(await use({ op: "open", app: token }), {
			status: "needs_grant",
		});
	assert.equal((await open(c, "r", other)).status, "stale");
	assert.equal(state.prompts + state.opens + state.verifies, 0);
	const waiting = open(c);
	assert.equal(state.prompts, 1);
	assert.equal(state.opens, 0);
	assert.equal("access" in desk.view(scope), false);
	assert.ok(!JSON.stringify(desk.view(scope)).includes(reason));
	assert.equal(
		desk.owner(scope, { op: "decide_native", id: c, approve: true } as never),
		"unsupported",
	);
	assert.equal((await open(c)).status, "busy");
	assert.equal((await use({ op: "open", app })).status, "busy");
	decision.resolve({ status: "granted" });
	assert.deepEqual(await waiting, {
		status: "opened",
		nativeWindows: [],
		targets: [{ name, app }],
	});
	assert.equal(state.opens, 1);
	assert.equal(state.verifies, 3);
	assert.equal(state.prompts, 1);
	desk.end(scope, "r");
	desk.begin(scope, "second");
	assert.equal(
		(await use({ op: "open", app }, "second")).status,
		"already_open",
	);
	assert.equal(state.prompts, 1);
	assert.equal(desk.owner(scope, { op: "revoke_native", app }), "ok");
	assert.equal(state.closed, 1);
	assert.equal((await use({ op: "open", app }, "second")).status, "stopped");
});
it("bad text, stale candidates, another run and missing authority never open a target", async (t) => {
	const { desk, use, discover, open, state, name } = fixture(t);
	assert.throws(() =>
		desk.registerNative(name.toUpperCase(), () => {
			throw Error();
		}),
	);
	for (const query of ["/Applications", "a:b", "\n", "\u202eabc"])
		assert.equal(
			(await use({ op: "candidates", query })).status,
			"invalid_text",
		);
	const stale = await discover();
	await discover();
	assert.equal((await open(stale)).status, "stale");
	for (const why of ["  ", "x\ny", "\u202eabc", "x".repeat(161)])
		assert.equal(
			(await use({ op: "open", candidate: await discover(), reason: why }))
				.status,
			"invalid_text",
		);
	const last = await discover();
	desk.end(scope, "r");
	desk.begin(scope, "again");
	assert.equal((await open(last, "again")).status, "stale");
	const missing = (await use({ op: "candidates", query: "其他" }, "again"))
		.candidates![0].candidate!;
	assert.equal((await open(missing, "again")).status, "permission_unavailable");
	assert.equal(state.opens + state.prompts, 0);
});
for (const event of [
	"denied",
	"stopped",
	"expired",
	"revoked",
	"identity changed",
	"run ended",
	"session deleted",
	"manual step",
	"system permission",
	"locked",
]) {
	it(`local permission ${event}: late decisions cannot connect or fall back`, async (t) => {
		const { desk, use, discover, open, state, decision, port } = fixture(
			t,
			event === "expired" ? 25 : 60000,
		);
		const waiting = open(await discover());
		assert.equal(state.prompts, 1);
		let expected = "stopped";
		switch (event) {
			case "denied":
				expected = "declined";
				decision.resolve({ status: "declined" });
				break;
			case "expired":
				expected = "expired";
				break;
			case "stopped":
				desk.owner(scope, { op: "stop" });
				break;
			case "revoked":
				desk.revoke();
				break;
			case "identity changed":
				expected = "outOfScope";
				state.changed = true;
				decision.resolve({ status: "granted", port });
				break;
			case "run ended":
				desk.end(scope, "r");
				break;
			case "session deleted":
				desk.endSession("owner", true);
				break;
			case "manual step":
				await desk.invoke(scope, "r", {
					op: "request_user",
					reason: "请本人处理",
				});
				break;
			case "system permission":
				expected = "missing_system_permission";
				decision.resolve({ status: "missing_system_permission" });
				break;
			case "locked":
				expected = "locked";
				decision.resolve({ status: "locked" });
				break;
		}
		assert.deepEqual(await waiting, { status: expected });
		if (event === "session deleted")
			assert.deepEqual(desk.view(scope).events, []);
		decision.resolve({ status: "granted", port });
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(desk.view(scope).allowed, false);
		assert.equal(state.opens, 0);
		assert.equal(state.aborts, 1);
		assert.equal((await use({ op: "candidates" })).status, "stopped");
		if (!["system permission", "denied", "locked"].includes(event))
			assert.equal(state.closed, 1);
	});
}
it("target replacement blocks first use and a previously authorized live app", async (t) => {
	for (const prior of [false, true]) {
		const { desk, use, discover, open, state, decision, app } = fixture(t);
		const c = await discover();
		if (prior) {
			decision.resolve({ status: "granted" });
			assert.equal((await open(c)).status, "opened");
		}
		state.changed = true;
		assert.equal(
			(await (prior ? use({ op: "open", app }) : open(c))).status,
			"outOfScope",
		);
		assert.equal(desk.view(scope).running, false);
		assert.equal(desk.view(scope).allowed, false);
		assert.equal(state.opens, prior ? 1 : 0);
		assert.equal(state.prompts, prior ? 1 : 0);
	}
});
it("a missing system permission keeps only a short-lived target bookmark, not an action or app grant", async (t) => {
	const { desk, use, discover, open, state, decision, name } = fixture(t);
	const old = await discover();
	decision.resolve({ status: "missing_system_permission" });
	await open(old);
	assert.equal((await use({ op: "resume" })).status, "stopped");
	assert.equal(
		(await use({ op: "resume" }, "r", other)).status,
		"no_checkpoint",
	);
	assert.ok(desk.begin(scope, "fixed"));
	const next = await use({ op: "resume" }, "fixed");
	assert.equal(next.candidates?.length, 1);
	assert.equal(next.candidates?.[0].name, name);
	assert.ok(
		next.candidates?.[0].candidate && next.candidates[0].candidate !== old,
	);
	assert.equal((await use({ op: "resume" }, "fixed")).status, "no_checkpoint");
	assert.equal(state.opens, 0);
	assert.equal(state.prompts, 1);
});
it("native port and grant have the same lifetime; failure never reconnects without consent", async (t) => {
	const { desk, use, discover, open, decision, app, state } = fixture(t);
	let n = 0;
	decision.resolve({
		status: "granted",
		port: {
			close() {
				state.closed++;
			},
			async send() {
				if (n++ === 0) return { status: "listed", windows: [] };
				return { status: "sensitiveField" };
			},
		},
	});
	assert.equal((await open(await discover())).status, "opened");
	assert.equal((await use({ op: "windows", app })).status, "sensitiveField");
	assert.equal(state.closed, 1);
	assert.equal(state.opens, 0);
	assert.equal(desk.view(scope).allowed, false);
	assert.ok(desk.begin(scope, "later"));
	const again = await use({ op: "resume" }, "later");
	assert.ok(again.candidates?.[0].candidate);
	assert.equal(again.candidates[0].app, undefined);
	assert.equal(
		(await use({ op: "open", app }, "later")).status,
		"connection_lost",
	);
});
it("locate refuses competing windows, changed matches and empty results; resume keeps only the interface", async (t) => {
	for (const variant of ["two", "changed", "empty", "minimized", "unique"]) {
		const { desk, open, use, state, discover, decision, app } = fixture(t);
		const first = randomUUID(),
			last = randomUUID();
		let reads = 0,
			writes = 0;
		const issued: string[] = [];
		decision.resolve({
			status: "granted",
			port: {
				close() {},
				async send(cmd) {
					if (cmd.op === "windows")
						return {
							status: "listed",
							windows: [first, last].map((ref) => ({
								ref,
								width: 640,
								height: 480,
								minimized: variant === "minimized" && ref === first,
							})),
						};
					if (cmd.op === "observe") {
						reads++;
						const role = "textArea";
						const field =
							variant !== "empty" && (variant === "two" || cmd.window === last);
						const ref = randomUUID();
						issued.push(ref);
						return {
							status: "observed",
							view: {
								snapshot: randomUUID(),
								window: cmd.window,
								nodes: [
									reads === 3
										? { role: "window", parent: -1 }
										: { parent: -1, role: "window" },
									...(field
										? [
												{
													parent: 0,
													role,
													ref,
													empty: true,
													operation: "fill",
													label:
														variant === "changed" && reads === 3
															? "其他"
															: "文稿",
												},
											]
										: []),
								],
							},
						};
					}
					assert.equal(cmd.op, "fill");
					assert.equal(cmd.ref, issued.at(-1));
					writes++;
					return { status: "verified" };
				},
			},
		});
		assert.equal((await open(await discover())).status, "opened");
		const result = await use({ op: "locate", app, operation: "fill" });
		if (variant === "unique") {
			assert.equal(result.windowRef, last);
			assert.equal(result.match?.ref, issued[2]);
			assert.equal(
				(
					await use({
						op: "fill",
						app,
						ref: result.match!.ref!,
						snapshot: result.snapshot!,
						text: "test",
					})
				).status,
				"verified",
			);
			assert.equal(writes, 1);
			continue;
		}
		assert.equal(
			result.status,
			variant === "two"
				? "ambiguous"
				: variant === "empty"
					? "not_found"
					: variant === "changed"
						? "interface_changed"
						: "unsupported",
		);
		assert.equal(result.snapshot, undefined);
		assert.equal(result.match, undefined);
		assert.equal((await use({ op: "windows", app })).status, "stopped");
		assert.equal(writes, 0);
		assert.equal(state.opens, 0);
		assert.ok(desk.begin(scope, "next"));
		assert.equal((await use({ op: "resume" }, "next")).candidates?.length, 1);
	}
});
it("idle peer loss invalidates approval before any new use, even without a failed write", async (t) => {
	const { desk, use, open, app, state, decision, port, discover } = fixture(t);
	const live = { ...port, closed: false };
	decision.resolve({ status: "granted", port: live });
	assert.equal((await open(await discover())).status, "opened");
	desk.end(scope, "r");
	live.closed = true;
	assert.ok(desk.begin(scope, "fresh"));
	assert.deepEqual(desk.view(scope).nativeApps, []);
	assert.equal(
		(await use({ op: "open", app }, "fresh")).status,
		"connection_lost",
	);
	assert.equal((await use({ op: "candidates" }, "fresh")).status, "stopped");
	assert.ok(desk.begin(scope, "after"));
	const list = await use({ op: "resume" }, "after");
	assert.ok(list.candidates?.[0].candidate);
	assert.equal(list.candidates?.[0].app, undefined);
	assert.deepEqual([state.opens, state.closed, state.prompts], [0, 1, 1]);
});
it("denied or uncertain results have no bookmark and cannot be retried by resume", async (t) => {
	for (const status of ["declined", "unknown"]) {
		const { desk, open, use, decision, discover, state } = fixture(t);
		decision.resolve(
			status === "declined"
				? { status }
				: {
						status: "granted",
						port: {
							close() {},
							async send() {
								return { status: "unknown" };
							},
						},
					},
		);
		assert.equal((await open(await discover())).status, status);
		assert.ok(desk.begin(scope, "after"));
		assert.equal(
			(await use({ op: "resume" }, "after")).status,
			"no_checkpoint",
		);
		assert.deepEqual([state.opens, state.prompts], [0, 1]);
	}
});

it("an unseen panel is not a denial or grant; offer only a new candidate on explicit resume", async (t) => {
	const { desk, open, discover, use, state, decision } = fixture(t);
	const prev = await discover();
	decision.resolve({ status: "panel_not_visible" });
	assert.equal((await open(prev)).status, "panel_not_visible");
	assert.equal((await use({ op: "candidates" })).status, "stopped");
	assert.equal(desk.view(scope).allowed, false);
	assert.ok(desk.begin(scope, "later"));
	const fresh = await use({ op: "resume" }, "later");
	assert.ok(fresh.candidates?.[0].candidate);
	assert.notEqual(fresh.candidates[0].candidate, prev);
	assert.deepEqual([state.prompts, state.opens], [1, 0]);
});
