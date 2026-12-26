import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { Desk, scopeOf } from "../host/desk.ts";
import { surfaceView, type SurfacePort } from "../host/surface.ts";
import type { NativeRequest } from "../contract.ts";

const window = randomUUID(),
	ref = randomUUID(),
	snapshot = randomUUID();
const root = { parent: -1, role: "window" };
const field = {
	parent: 0,
	role: "textArea",
	operation: "fill",
	empty: true,
	ref,
};
const view = { window, snapshot, nodes: [root, field] };
const listing = {
	status: "listed",
	windows: [{ ref: window, width: 420, height: 230, minimized: false }],
};
const observed = { status: "observed", view };
const scope = scopeOf("owner", "first");
function host(t: TestContext, send: SurfacePort["send"]) {
	const dir = mkdtempSync(join(tmpdir(), "surface-test-"));
	const desk = new Desk(dir);
	t.after(() => {
		desk.dispose();
		rmSync(dir, { recursive: true, force: true });
	});
	let opens = 0,
		closes = 0;
	const open = () => {
		opens++;
		return {
			send,
			close: () => {
				closes++;
			},
		};
	};
	const titleA = "Target " + randomUUID(),
		titleB = "Target " + randomUUID();
	const permit = async () => ({ status: "granted" as const });
	const a = desk.registerNative(titleA, open, undefined, permit),
		b = desk.registerNative(titleB, open, undefined, permit);
	const use = (request: NativeRequest, run = "r1", key = scope) =>
		desk.invoke(key, run, { op: "native", request });
	const grant = async (
		app: string,
		name = app === a ? titleA : titleB,
		renew = false,
	) => {
		const key = scopeOf("owner", "allow"),
			run = randomUUID();
		assert.ok(desk.begin(key, run));
		try {
			const choices = await use({ op: "candidates", query: name }, run, key);
			const candidate = choices.candidates?.[0]?.candidate;
			assert.ok(candidate);
			const allowed = await desk.authorize(key, run, candidate, "测试访问权限");
			const token = allowed.targets?.[0]?.app;
			assert.ok(token);
			assert.deepEqual(allowed, {
				status: "granted",
				targets: [{ app: token, name }],
			});
			if (renew) assert.notEqual(token, app);
			else assert.equal(token, app);
			return token;
		} finally {
			desk.end(key, run);
		}
	};
	const revoke = (app: string) =>
		desk.owner(scope, { op: "revoke_native", app });
	assert.ok(desk.begin(scope, "r1"));
	return { desk, a, b, use, grant, revoke, counts: () => [opens, closes] };
}
it("surface wire: forbid opaque metadata, illegal actions, reused tokens, hidden descendants and cross-window replies", () => {
	assert.ok(surfaceView(view, window));
	assert.equal(surfaceView({ ...view }, randomUUID()), false);
	for (const node of [
		{ ...field, enabled: false },
		{ ...field, empty: false },
		{ ...field, role: "button" },
		{ ...field, role: "webArea" },
		{ ...field, role: "secureTextField" },
		{ ...field, operation: "click" },
		{ ...field, ref: snapshot },
		{ ...field, pid: 5 },
		{ ...field, text: "private" },
		{ ...field, label: "a\n" },
		{ ...field, parent: 5 },
	])
		assert.ok(!surfaceView({ ...view, nodes: [root, node] }, window));
	for (const wrong of [
		{ ...view, path: "/" },
		{ ...view, nodes: [root, field, field] },
		{ ...view, nodes: [root, field, { parent: 1, role: "button" }] },
	])
		assert.ok(!surfaceView(wrong, window));
});
it("registration is not a grant; isolate app tokens, lifetimes, scopes and stale references", async (t) => {
	const calls: string[] = [];
	const { desk, a, b, use, grant, revoke, counts } = host(t, async (cmd) => {
		calls.push(cmd.op);
		return cmd.op === "windows"
			? listing
			: cmd.op === "observe"
				? observed
				: { status: "verified" };
	});
	assert.equal((await use({ op: "apps" })).status, "needs_grant");
	assert.equal((await use({ op: "open", app: a })).status, "needs_grant");
	await grant(a);
	assert.equal((await use({ op: "open", app: b })).status, "needs_grant");
	assert.deepEqual(counts(), [0, 0]);
	assert.equal((await use({ op: "open", app: a })).status, "opened");
	assert.equal((await use({ op: "open", app: a })).status, "already_open");
	const other = scopeOf("owner", "second");
	desk.begin(other, "r2");
	assert.equal(
		(await use({ op: "windows", app: a }, "r2", other)).status,
		"busy",
	);
	const inspect = { op: "observe", app: a, window } as const;
	assert.equal((await use(inspect)).status, "observed");
	const write = { op: "fill", app: a, ref, snapshot, text: "test" } as const;
	await grant(b);
	assert.equal((await use({ ...write, app: b })).status, "stale");
	assert.equal((await use(write)).status, "stale");
	await use(inspect);
	desk.end(scope, "r1");
	desk.begin(scope, "r3");
	assert.equal((await use(write, "r3")).status, "stale");
	assert.equal((await use(inspect, "r3")).status, "stale");
	await use({ op: "windows", app: a }, "r3");
	assert.equal((await use(inspect, "r3")).status, "observed");
	revoke(a);
	const renewed = await grant(a, undefined, true);
	assert.equal((await use(write, "r3")).status, "stopped");
	assert.ok(desk.begin(scope, "r4"));
	assert.equal((await use({ op: "open", app: a }, "r4")).status, "needs_grant");
	assert.equal(revoke(a), "unsupported");
	assert.equal((await use({ ...write, app: renewed }, "r4")).status, "stale");
	assert.deepEqual(counts(), [1, 1]);
	assert.equal(desk.view(scope).nativeApps?.length, 2);
	assert.equal(calls.filter((op) => op === "fill").length, 0);
});
it("late observations never leave after stop; an interrupted write is unknown and cannot be replayed", async (t) => {
	for (const op of ["read", "write"]) {
		let pending = false,
			calls = 0;
		const gate = Promise.withResolvers<unknown>();
		const { desk, a, grant, use, counts } = host(t, async (cmd) => {
			if (cmd.op === "windows") return listing;
			if (cmd.op === "observe" && op === "write") return observed;
			pending = true;
			calls++;
			return gate.promise;
		});
		await grant(a);
		await use({ op: "open", app: a });
		const inspect = { op: "observe", app: a, window } as const;
		if (op === "write") await use(inspect);
		const q =
			op === "read"
				? inspect
				: ({ op: "fill", app: a, snapshot, ref, text: "test" } as const);
		const task = use(q);
		assert.ok(pending);
		assert.equal((await use(inspect)).status, "busy");
		desk.owner(scope, { op: "stop" });
		gate.resolve(op === "read" ? observed : { status: "verified" });
		assert.deepEqual(await task, {
			status: op === "read" ? "stopped" : "unknown",
		});
		assert.deepEqual(await use(q), { status: "stopped" });
		assert.equal(calls, 1);
		assert.deepEqual(counts(), [1, 1]);
		assert.ok(desk.view(scope).allowed);
	}
});
it("trusted enrollment can add a new app without recompiling or inheriting grants; revocation is not a global stop", async (t) => {
	let sent = 0;
	const { desk, a, use, grant, revoke } = host(t, async (cmd) =>
		cmd.op === "windows" ? listing : observed,
	);
	await grant(a);
	const another = scopeOf("different session", "main");
	desk.begin(another, "job");
	const extraName = "new " + randomUUID();
	const extra = desk.registerNative(
		extraName,
		() => ({
			close() {},
			async send(cmd) {
				if (cmd.op === "windows") return listing;
				if (cmd.op === "observe") return observed;
				sent++;
				return { status: "verified" };
			},
		}),
		undefined,
		async () => ({ status: "granted" }),
	);
	assert.deepEqual(
		(await use({ op: "apps" })).targets?.map((t) => t.app),
		[a],
	);
	const second = (q: NativeRequest) => use(q, "job", another);
	assert.equal(
		(await second({ op: "open", app: extra })).status,
		"needs_grant",
	);
	await grant(extra, extraName);
	await use({ op: "open", app: a });
	await second({ op: "open", app: extra });
	await second({ op: "observe", app: extra, window });
	await use({ op: "observe", app: a, window });
	revoke(a);
	assert.equal((await use({ op: "apps" })).status, "stopped");
	assert.equal(
		(await second({ op: "fill", app: extra, snapshot, ref, text: "new" }))
			.status,
		"verified",
	);
	assert.equal(sent, 1);
});
it("refuse invalid or mismatched actions, stale snapshots and legacy calls without dispatch", async (t) => {
	let writes = 0;
	const { desk, a, use, grant } = host(t, async (cmd) => {
		if (cmd.op === "windows") return listing;
		if (cmd.op === "observe") return observed;
		writes++;
		return { status: "verified" };
	});
	await grant(a);
	assert.equal((await use({ op: "windows", app: a })).status, "open_first");
	assert.equal(
		(await desk.invoke(scope, "r1", { op: "launch", app: "boop-lab" })).status,
		"unsupported",
	);
	assert.equal(desk.owner(scope, { op: "enable" }), "unsupported");
	await use({ op: "open", app: a });
	const observe = { op: "observe", app: a, window } as const;
	const fill = { op: "fill", app: a, snapshot, ref, text: "new" } as const;
	for (const text of ["中".repeat(342), "\0", "\r", "\ud800"]) {
		await use(observe);
		assert.equal((await use({ ...fill, text })).status, "invalid_text");
		assert.equal((await use(fill)).status, "stale");
	}
	await use(observe);
	assert.equal(
		(await use({ op: "check", app: a, snapshot, ref, checked: true })).status,
		"stale",
	);
	await use(observe);
	assert.equal((await use({ ...fill, ref: randomUUID() })).status, "stale");
	assert.equal(writes, 0);
});
it("lost, malformed and unknown delivery receipts are terminal; do not repeat a launch or write", async (t) => {
	for (const failure of ["open", "write", "bad reply", "unknown"]) {
		let dispatched = 0;
		const { a, grant, use, counts } = host(t, async (cmd) => {
			if (failure !== "open" && cmd.op === "windows") return listing;
			if (cmd.op === "observe") return observed;
			dispatched++;
			if (failure === "bad reply")
				return { status: "verified", text: "secret" };
			if (failure === "unknown") return { status: "unknown" };
			throw Error("disconnected");
		});
		await grant(a);
		const open = { op: "open", app: a } as const;
		const write = { op: "fill", app: a, snapshot, ref, text: "test" } as const;
		if (failure !== "open") {
			await use(open);
			await use({ op: "observe", app: a, window });
		}
		assert.deepEqual(await use(failure === "open" ? open : write), {
			status: "unknown",
		});
		assert.deepEqual(await use(open), { status: "stopped" });
		assert.deepEqual(counts(), [1, 1]);
		assert.equal(dispatched, 1);
	}
});
it("finding by live semantics never guesses a position or silently permits a neighboring field", async (t) => {
	const neighbor = randomUUID();
	const label = "Café";
	let nodes = [
		root,
		{ ...field, label },
		{ ...field, ref: neighbor, label: "Cafe\u0301" },
	];
	const written: string[] = [];
	const { a, grant, use } = host(t, async (c) => {
		if (c.op === "windows") return listing;
		if (c.op === "observe")
			return { status: "observed", view: { ...view, nodes } };
		written.push(c.ref);
		return { status: "verified" };
	});
	await grant(a);
	await use({ op: "open", app: a });
	const find = {
		op: "find",
		app: a,
		window,
		operation: "fill",
		label,
	} as const;
	const write = { op: "fill", app: a, snapshot, ref, text: "new" } as const;
	assert.deepEqual(await use(find), { status: "ambiguous" });
	assert.deepEqual(await use(write), { status: "stale" });
	nodes = [
		root,
		{ ...field, ref: neighbor, label: "Café 2" },
		{ ...field, label: "Cafe\u0301" },
	];
	assert.deepEqual(await use({ ...find, label: "Caf" }), {
		status: "not_found",
	});
	assert.deepEqual(await use({ ...find, role: "textField" }), {
		status: "not_found",
	});
	const match = await use(find);
	assert.equal(match.match?.ref, ref);
	assert.equal(match.surface, undefined);
	assert.deepEqual(await use({ ...write, ref: neighbor }), { status: "stale" });
	assert.equal((await use(find)).status, "found");
	assert.deepEqual(await use(write), { status: "verified" });
	assert.deepEqual(written, [ref]);
});
