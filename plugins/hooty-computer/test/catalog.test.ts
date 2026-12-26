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
function registry(t: TestContext) {
	const folder = mkdtempSync(join(tmpdir(), "discovery-"));
	const state = {
		owner: "a".repeat(64),
		name: "Example " + randomUUID(),
		identity: "b".repeat(64),
		decision: "granted",
		opened: "connected",
		bad: false,
	};
	const steps: string[] = [];
	let count = 0;
	const desk = new Desk(folder);
	const source: Transport = {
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
					if (q.op === "windows") return { status: "listed", windows: [] };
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
