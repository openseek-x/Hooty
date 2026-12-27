import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import type { NativeRequest } from "../contract.ts";
import { directory, type Transport } from "../host/catalog.ts";
import { Desk } from "../host/desk.ts";

type Pipe = Awaited<ReturnType<Transport["open"]>>;
function registry(t: TestContext, inventoryOnly = false) {
	const folder = mkdtempSync(join(tmpdir(), "discovery-"));
	const state = {
		owner: "a".repeat(64),
		name: "Example " + randomUUID(),
		identity: "b".repeat(64),
		decision: "granted",
		opened: "connected",
		listing: "listed",
		bad: false,
	};
	const steps: string[] = [];
	let count = 0;
	const desk = new Desk(folder);
	const source: Transport = {
		inventoryOnly,
		verify() {},
		dispose() {
			steps.push("dispose");
		},
		async open() {
			const id = ++count;
			let closed = false;
			const pipe: Pipe = {
				get closed() {
					return closed;
				},
				close() {
					closed = true;
				},
				async send(q) {
					assert.equal(closed, false);
					steps.push(id + ":" + q.op);
					if (q.op === "discover") {
						assert.equal(q.owner, state.owner);
						if (q.query && q.query !== state.name)
							return { status: "catalog", entries: [] };
						return {
							status: "catalog",
							entries: [
								{
									name: state.name,
									identity: state.identity,
									...(state.bad ? { pid: 42 } : {}),
								},
							],
						};
					}
					if (q.op === "authorize") {
						assert.equal(q.slot, state.identity);
						return { status: state.decision };
					}
					if (q.op === "connect") {
						assert.equal(q.slot, state.identity);
						return { status: state.opened };
					}
					if (q.op === "windows" || q.op === "inspect") {
						if (q.op === "inspect") assert.equal(q.slot, state.identity);
						return state.listing === "listed"
							? { status: "listed", windows: [] }
							: { status: state.listing };
					}
					throw Error("unexpected request");
				},
			};
			return pipe;
		},
	};
	desk.bindDirectory(directory(source, () => state.owner));
	t.after(() => {
		desk.dispose();
		rmSync(folder, { recursive: true, force: true });
	});
	assert.equal(desk.begin("scope", "1"), true);
	const use = (request: NativeRequest, run = "1") =>
		desk.invoke("scope", run, { op: "native", request });
	const first = async () => {
		const reply = await use({ op: "candidates", intent: "text" });
		assert.equal(reply.status, "listed");
		const candidate = reply.candidates?.[0].candidate;
		assert.ok(candidate);
		assert.deepEqual(reply.candidates, [{ name: state.name, candidate }]);
		assert.ok(!JSON.stringify(reply).includes(state.identity));
		return candidate;
	};
	const open = (candidate: string, run = "1") =>
		use({ op: "open", candidate, reason: "核对当前窗口。" }, run);
	return { state, steps, desk, use, first, open };
}
it("desktop: dynamic lookup and revalidation issue only fresh, scope-bound capabilities", async (t) => {
	const { steps, desk, use, first, open } = registry(t);
	assert.throws(() =>
		desk.registerNative("Injected", () => {
			throw Error();
		}),
	);
	assert.equal(desk.begin("other", "o"), false);
	assert.equal(
		(await use({ op: "candidates", intent: "named" })).status,
		"intent_required",
	);
	assert.equal(
		(await use({ op: "candidates", intent: "text", query: "/tmp/tool" }))
			.status,
		"invalid_text",
	);
	const a = await first();
	assert.deepEqual(steps, ["1:discover"]);
	const b = await first();
	assert.notEqual(a, b);
	assert.equal((await open(a)).status, "stale");
	const result = await open(b);
	assert.equal(result.status, "opened");
	assert.deepEqual(steps.slice(2), [
		"3:discover",
		"3:authorize",
		"3:connect",
		"3:windows",
	]);
	const app = result.targets![0].app;
	desk.end("scope", "1");
	assert.equal(desk.view("scope").allowed, false);
	desk.begin("scope", "2");
	assert.equal((await use({ op: "open", app }, "2")).status, "needs_grant");
});
it("desktop: changed signed identity, service owner or extra metadata cannot connect", async (t) => {
	for (const what of ["identity", "owner", "bad"] as const) {
		const { state, steps, first, open, use } = registry(t);
		const a = await first();
		if (what === "bad") state.bad = true;
		else state[what] = "e".repeat(64);
		assert.equal(
			(await open(a)).status,
			what === "owner" ? "outOfScope" : "catalog_changed",
		);
		assert.ok(steps.every((s) => s.endsWith(":discover")));
		assert.equal((await use({ op: "candidates" })).status, "stopped");
	}
});
it("desktop: denial halts before connect; a foreground target permits only a fresh same-identity lookup", async (t) => {
	for (const denied of [true, false]) {
		const { desk, state, steps, first, open, use } = registry(t);
		if (denied) state.decision = "declined";
		else state.opened = "foreground";
		const a = await first();
		assert.equal((await open(a)).status, denied ? "declined" : "foreground");
		assert.equal(steps.at(-1), denied ? "2:authorize" : "2:connect");
		assert.equal((await use({ op: "candidates" })).status, "stopped");
		assert.ok(desk.begin("scope", "2"));
		const again = await use({ op: "resume" }, "2");
		assert.equal(again.status, denied ? "no_checkpoint" : "listed");
		if (!denied) {
			const b = again.candidates![0].candidate!;
			assert.ok(b && b !== a);
			state.opened = "connected";
			assert.equal((await open(b, "2")).status, "opened");
		}
	}
});
it("desktop: late discovery cannot populate another run or expose a registration fallback", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "lookup-"));
	const desk = new Desk(dir);
	t.after(() => {
		desk.dispose();
		rmSync(dir, { recursive: true, force: true });
	});
	const block = Promise.withResolvers<void>();
	let cancelled = false;
	desk.bindDirectory({
		async lookup(_, signal) {
			await block.promise;
			cancelled = signal.aborted;
			return { status: "listed", entries: [] };
		},
		dispose() {},
	});
	const request = { op: "native", request: { op: "candidates" } } as const;
	desk.begin("s", "1");
	const first = desk.invoke("s", "1", request);
	assert.equal((await desk.invoke("s", "1", request)).status, "busy");
	desk.end("s", "1");
	desk.begin("s", "2");
	block.resolve();
	assert.equal((await first).status, "stopped");
	assert.equal(cancelled, true);
});
it("desktop: non-prompting status checks only the launch and live connection, never the user keychain or app", async (t) => {
	const { desk, first, open, steps } = registry(t);
	const check = () => desk.nativeStatus("scope", "1");
	assert.deepEqual(await check(), { status: "needs_grant" });
	assert.deepEqual(steps, []);
	await open(await first());
	const before = steps.slice();
	assert.deepEqual(await check(), { status: "ready" });
	assert.deepEqual(steps, before);
	desk.end("scope", "1");
	assert.deepEqual(await check(), { status: "stopped" });
	assert.deepEqual(steps, before);
});

it("desktop: a creation binds this run, forbids re-selection and leaves no bookmark for another document", async (t) => {
	for (const attempt of [
		"candidates",
		"relist",
		"locate",
		"wrongWindow",
		"effect",
		"missing",
		"replay",
		"replace",
		"pause",
		"stale",
	] as const) {
		const folder = mkdtempSync(join(tmpdir(), "created-"));
		const desk = new Desk(folder);
		t.after(() => {
			desk.dispose();
			rmSync(folder, { recursive: true, force: true });
		});
		const name = "Document Example",
			window = randomUUID(),
			created = randomUUID(),
			snapshot = randomUUID(),
			ref = randomUUID(),
			field = randomUUID(),
			view = randomUUID();
		const log: string[] = [];
		const port: import("../host/surface.ts").SurfacePort = {
			close() {},
			async send(cmd) {
				log.push(cmd.op);
				switch (cmd.op) {
					case "windows":
						return {
							status: "listed",
							windows: [
								{ ref: window, width: 480, height: 360, minimized: false },
							],
						};
					case "menu":
						return {
							status: "menu",
							snapshot,
							commands: [{ operation: "newDocument", label: "New", ref }],
						};
					case "newDocument":
						return { status: "verified", windowRef: created };
					case "observe":
						assert.equal(cmd.window, created);
						return {
							status: "observed",
							view: {
								window: created,
								snapshot: view,
								nodes: [
									{ parent: -1, role: "window" },
									...(attempt === "missing"
										? []
										: [
												{
													role: "textArea",
													parent: 0,
													operation: "fill",
													empty: true,
													ref: field,
												},
											]),
								],
							},
						};
					case "fill":
						assert.equal(cmd.ref, field);
						return { status: "verified" };
					default:
						throw Error("unexpected command");
				}
			},
		};
		desk.bindDirectory({
			dispose() {},
			async lookup() {
				log.push("lookup");
				return {
					status: "listed",
					entries: [
						{
							name,
							key: { intent: "text", identity: "a".repeat(64) },
							verify() {},
							async authorize() {
								return { status: "granted", port };
							},
						},
					],
				};
			},
		});
		const use = (request: NativeRequest, run = "t") =>
			desk.invoke("s", run, { op: "native", request });
		assert.ok(desk.begin("s", "t"));
		const candidate = (await use({ op: "candidates", intent: "text" }))
			.candidates?.[0]?.candidate;
		assert.ok(candidate);
		const app = (
			await use({ op: "open", candidate, reason: "仅新建测试文稿。" })
		).targets?.[0]?.app;
		assert.ok(app);
		assert.equal((await use({ op: "menu", app })).status, "menu");
		assert.deepEqual(await use({ op: "newDocument", app, snapshot, ref }), {
			status: "verified",
			windowRef: created,
		});
		const fill = {
			op: "fill",
			app,
			snapshot: view,
			ref: field,
			text: "仅一次",
		} as const;
		let status: string;
		switch (attempt) {
			case "candidates":
				status = (await use({ op: "candidates", intent: "text" })).status;
				break;
			case "relist":
				status = (await use({ op: "windows", app })).status;
				break;
			case "locate":
				status = (await use({ op: "locate", app, operation: "fill" })).status;
				break;
			case "wrongWindow":
				status = (await use({ op: "observe", app, window })).status;
				break;
			case "effect":
				status = (
					await use({ op: "effect", app, window: created, operation: "send" })
				).status;
				break;
			case "missing":
				status = (
					await use({ op: "find", app, window: created, operation: "fill" })
				).status;
				break;
			case "pause":
				status = (
					await desk.invoke("s", "t", {
						op: "request_user",
						reason: "请本人确认文稿。",
					})
				).status;
				break;
			case "stale":
				status = (await use(fill)).status;
				break;
			default:
				assert.equal(
					(await use({ op: "observe", app, window: created })).status,
					"observed",
				);
				assert.equal((await use(fill)).status, "verified");
				status = (
					await use({ ...fill, op: attempt === "replace" ? "replace" : "fill" })
				).status;
		}
		assert.equal(
			status,
			attempt === "missing"
				? "not_found"
				: attempt === "pause"
					? "needs_user"
					: attempt === "stale"
						? "stale"
						: "documentBound",
		);
		assert.equal((await use({ op: "menu", app })).status, "stopped");
		assert.ok(desk.begin("s", "new"));
		assert.deepEqual(await use({ op: "resume" }, "new"), {
			status: "no_checkpoint",
		});
		assert.deepEqual(log, [
			"lookup",
			"windows",
			"menu",
			"newDocument",
			...(["replace", "replay"].includes(attempt)
				? ["observe", "fill"]
				: attempt === "missing"
					? ["observe"]
					: []),
		]);
	}
});

it("desktop: the inventory-only probe cannot dispatch connect, observation or an action", async (t) => {
	for (const status of [
		"listed",
		"instanceUnavailable",
		"windowBlocked",
		"windowsUnavailable",
		"declined",
	]) {
		const { state, steps, first, open, use } = registry(t, true);
		if (status === "declined") state.decision = status;
		else state.listing = status;
		const result = await open(await first());
		assert.equal(result.status, status === "listed" ? "opened" : status);
		if (status === "listed") {
			assert.deepEqual(result.nativeWindows, []);
			const app = result.targets?.[0]?.app;
			assert.ok(app);
			assert.notEqual((await use({ op: "windows", app })).status, "listed");
		} else assert.equal((await use({ op: "candidates" })).status, "stopped");
		assert.deepEqual(steps, [
			"1:discover",
			"2:discover",
			"2:authorize",
			...(status === "declined" ? [] : ["2:inspect"]),
		]);
	}
});
it("desktop: a proven attach separates list refusal from an uncertain launch; no retry", async (t) => {
	for (const [opened, listing, expected] of [
		["connected", "unsupported", "windowBlocked"],
		["connected", "stale", "windowsUnavailable"],
		["connected", "unavailable", "windowsUnavailable"],
		["instanceUnavailable", "listed", "instanceUnavailable"],
		["unknown", "listed", "unknown"],
		["connected", "unknown", "unknown"],
	]) {
		const { state, steps, first, open, use } = registry(t);
		state.opened = opened;
		state.listing = listing;
		assert.equal((await open(await first())).status, expected);
		assert.equal((await use({ op: "candidates" })).status, "stopped");
		assert.deepEqual(steps, [
			"1:discover",
			"2:discover",
			"2:authorize",
			"2:connect",
			...(opened === "connected" ? ["2:windows"] : []),
		]);
	}
});

it("desktop: inspect refusals belong only to their exact read-only phase and cannot resume", async (t) => {
	for (const [narrow, early, late, expected] of [
		[false, "auditBinding", "listed", "permission_unavailable"],
		[true, "editorOwner", "listed", "permission_unavailable"],
		[true, "auditOriginalInstance", "listed", "auditOriginalInstance"],
		[true, "granted", "noWindow", "noWindow"],
		[true, "granted", "auditFile", "unknown"],
		[true, "granted", "noWindow:private-name", "unknown"],
		[false, "granted", "noWindow", "unknown"],
		[false, "granted", "documentIdentity", "unknown"],
	] as const) {
		const { state, steps, first, open, desk, use } = registry(t, narrow);
		state.decision = early;
		state.listing = late;
		assert.deepEqual(await open(await first()), { status: expected });
		assert.deepEqual(steps, [
			"1:discover",
			"2:discover",
			"2:authorize",
			...(early !== "granted"
				? []
				: narrow
					? ["2:inspect"]
					: ["2:connect", "2:windows"]),
		]);
		assert.equal((await use({ op: "candidates" })).status, "stopped");
		assert.ok(desk.begin("scope", "2"));
		assert.deepEqual(await use({ op: "resume" }, "2"), {
			status: "no_checkpoint",
		});
	}
});
