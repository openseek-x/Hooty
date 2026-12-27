import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import type { NativeRequest } from "../contract.ts";
import { Desk, scopeOf } from "../host/desk.ts";
import { type SurfacePort, surfaceView } from "../host/surface.ts";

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
	const titleA = `Target ${randomUUID()}`,
		titleB = `Target ${randomUUID()}`;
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
	const extraName = `new ${randomUUID()}`;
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
		assert.equal(c.op, "fill");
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

it("new surface states must agree with their exact role, operation, enabled state and parent", () => {
	const offer = { parent: 0, ref, enabled: true };
	const radio = {
		...offer,
		role: "radioButton",
		operation: "select",
		selected: false,
	};
	const bar = {
		...offer,
		role: "scrollBar",
		operation: "scroll",
		position: 41,
	};
	const toggle = {
		...offer,
		role: "button",
		operation: "check",
		checked: false,
	};
	const replace = { ...field, operation: "replace", empty: false };
	for (const item of [radio, bar, toggle, replace])
		assert.ok(surfaceView({ ...view, nodes: [root, item] }, window));
	for (const item of [
		{ ...bar, position: 101 },
		{ ...bar, position: 0.1 },
		{ ...radio, selected: 1 },
		{ ...toggle, checked: undefined },
		{ ...toggle, operation: "press" },
		{ ...radio, role: "row" },
		{ ...field, checked: true },
		{ ...replace, empty: true },
		{ ...replace, value: "forged" },
	])
		assert.equal(surfaceView({ ...view, nodes: [root, item] }, window), false);
	assert.ok(
		surfaceView(
			{
				...view,
				nodes: [
					root,
					{ role: "list", parent: 0 },
					{ ...radio, parent: 1, role: "row", label: "Example" },
				],
			},
			window,
		),
	);
});
it("single-use action receipt: select, review replace, scroll; refusal or lost approval terminates this run", async (t) => {
	for (const code of [
		"verified",
		"actionDeclined",
		"actionExpired",
		"actionNotVisible",
		"permissionRevoked",
		"unknown",
	]) {
		const cases = [
			{
				node: { ...field, operation: "replace", empty: false },
				action: { op: "replace", text: "example" },
			},
			{
				node: {
					parent: 0,
					role: "radioButton",
					operation: "select",
					selected: false,
					ref,
					enabled: true,
				},
				action: { op: "select" },
			},
			{
				node: {
					parent: 0,
					role: "scrollBar",
					operation: "scroll",
					position: 50,
					ref,
					enabled: true,
				},
				action: { op: "scroll", direction: "down" },
			},
		] as const;
		for (const { node, action } of cases) {
			let dispatched = 0;
			const { use, a, grant } = host(t, async (q) => {
				if (q.op === "windows") return listing;
				if (q.op === "observe")
					return { status: "observed", view: { ...view, nodes: [root, node] } };
				assert.deepEqual(q, { ...action, snapshot, ref });
				dispatched++;
				return { status: code };
			});
			await grant(a);
			assert.equal((await use({ op: "open", app: a })).status, "opened");
			assert.equal(
				(await use({ op: "locate", operation: action.op, app: a })).status,
				"found",
			);
			const execute = { ...action, snapshot, ref, app: a };
			assert.equal((await use(execute)).status, code);
			assert.equal(
				(await use(execute)).status,
				code === "verified" ? "stale" : "stopped",
			);
			assert.equal(dispatched, 1);
		}
	}
});

it("only the exact new document menu receipt can be used, once, and cannot authorize a field", async (t) => {
	const calls: string[] = [];
	const row = { ref, operation: "newDocument" as const, label: "新建空白文稿" };
	const created = randomUUID();
	const {
		a: app,
		use,
		grant,
	} = host(t, async (cmd) => {
		calls.push(cmd.op);
		if (cmd.op === "windows") return listing;
		if (cmd.op === "menu")
			return { status: "menu", snapshot, commands: [{ ...row }] };
		if (cmd.op === "newDocument")
			return { status: "verified", windowRef: created };
		if (cmd.op === "observe" && cmd.window === created)
			return {
				status: "observed",
				view: { ...view, window: created, snapshot: randomUUID() },
			};
		throw Error("unexpected command");
	});
	await grant(app);
	assert.equal((await use({ op: "open", app })).status, "opened");
	const menu = () => use({ op: "menu", app });
	const create = () => use({ op: "newDocument", app, ref, snapshot });
	assert.deepEqual(await menu(), { status: "menu", snapshot, commands: [row] });
	assert.equal(
		(await use({ op: "fill", app, ref, snapshot, text: "x" })).status,
		"stale",
	);
	assert.equal((await create()).status, "stale");
	await menu();
	assert.deepEqual(await create(), { status: "verified", windowRef: created });
	assert.equal((await create()).status, "stale");
	assert.equal((await use({ op: "observe", app, window })).status, "stale");
	assert.equal(
		(await use({ op: "observe", app, window: created })).status,
		"observed",
	);
	assert.deepEqual(calls, [
		"windows",
		"menu",
		"menu",
		"newDocument",
		"observe",
	]);
	await use({ op: "windows", app });
	assert.equal(
		(await use({ op: "observe", app, window: created })).status,
		"stale",
	);
});
it("never accept arbitrary menu titles, injected paths, multiple commands or mismatched receipts", async (t) => {
	const fresh = { ref, operation: "newDocument", label: "New" };
	for (const commands of [
		[{ ...fresh, label: "Send" }],
		[{ ...fresh, operation: "delete" }],
		[{ ...fresh, argv: [] }],
		[{ ...fresh, ref: snapshot }],
		[fresh, fresh],
	]) {
		const {
			a: app,
			use,
			grant,
		} = host(t, async (cmd) =>
			cmd.op === "windows" ? listing : { status: "menu", snapshot, commands },
		);
		await grant(app);
		await use({ op: "open", app });
		assert.deepEqual(await use({ op: "menu", app }), { status: "unavailable" });
	}
});
it("no automatic retries after missing, denied, or uncertain File > New", async (t) => {
	for (const status of ["unknown", "actionDeclined", "empty"]) {
		let sent = 0;
		const {
			a: app,
			use,
			grant,
		} = host(t, async (cmd) => {
			if (cmd.op === "windows") return listing;
			if (cmd.op === "menu")
				return {
					status: "menu",
					snapshot,
					commands:
						status === "empty"
							? []
							: [{ ref, operation: "newDocument", label: "New" }],
				};
			sent++;
			return { status };
		});
		await grant(app);
		await use({ op: "open", app });
		const before = await use({ op: "menu", app });
		if (status === "empty")
			assert.deepEqual(before, { status: "menuUnavailable" });
		const create = () => use({ op: "newDocument", app, snapshot, ref });
		assert.equal(
			(await create()).status,
			status === "empty" ? "stopped" : status,
		);
		assert.equal((await create()).status, "stopped");
		assert.equal(sent, status === "empty" ? 0 : 1);
	}
});

it("sensitive offers never transport private fields, a native success is only local evidence and ends the run", async (t) => {
	for (const operation of ["send", "publish", "delete"] as const) {
		const calls: unknown[] = [];
		const {
			a: app,
			grant,
			use,
		} = host(t, async (cmd) => {
			calls.push(cmd);
			if (cmd.op === "windows") return listing;
			if (cmd.op === "effect")
				return { status: "effect", snapshot, ref, operation };
			return { status: "interfaceConfirmed" };
		});
		await grant(app);
		await use({ op: "open", app });
		const offer = await use({ op: "effect", window, operation, app });
		assert.deepEqual(offer, {
			status: "effect",
			snapshot,
			effect: { operation, ref },
		});
		const press = () =>
			use({ op: "commitEffect", operation, snapshot, ref, app });
		assert.deepEqual(await press(), { status: "interfaceConfirmed" });
		assert.deepEqual(await press(), { status: "stopped" });
		assert.deepEqual(calls, [
			{ op: "windows" },
			{ op: "effect", operation, window },
			{ op: "commitEffect", ref, snapshot, operation },
		]);
	}
});
it("no substitution of object, operation, window, control receipt or delivery receipt", async (t) => {
	for (const variant of [
		"object",
		"operation",
		"control",
		"window",
		"snapshot",
		"changed",
		"no proof",
		"denied",
		"cancelled",
		"ambiguous",
	] as const) {
		let presses = 0;
		const {
			a: app,
			grant,
			use,
		} = host(t, async (cmd) => {
			if (cmd.op === "windows") return listing;
			if (cmd.op === "effect")
				return {
					status: "effect",
					snapshot,
					ref,
					operation: variant === "changed" ? "delete" : "send",
					...(variant === "object"
						? { content: "must not cross the wire" }
						: {}),
				};
			presses++;
			if (variant === "cancelled") throw Error("EOF after dispatch");
			return {
				status:
					variant === "denied"
						? "actionDeclined"
						: variant === "ambiguous"
							? "unknown"
							: "verified",
			};
		});
		await grant(app);
		await use({ op: "open", app });
		const offer = await use({
			op: "effect",
			window: variant === "window" ? randomUUID() : window,
			operation: "send",
			app,
		});
		assert.equal(JSON.stringify(offer).includes("must not cross"), false);
		const result =
			variant === "control"
				? await use({ op: "newDocument", app, snapshot, ref })
				: await use({
						op: "commitEffect",
						app,
						snapshot: variant === "snapshot" ? randomUUID() : snapshot,
						ref,
						operation: variant === "operation" ? "delete" : "send",
					});
		if (["no proof", "cancelled", "ambiguous", "denied"].includes(variant)) {
			assert.equal(presses, 1);
			assert.equal(
				result.status,
				variant === "denied" ? "actionDeclined" : "unknown",
			);
		} else {
			assert.equal(presses, 0);
			assert.ok(["stopped", "stale"].includes(result.status));
		}
		assert.ok(
			["stopped", "stale"].includes(
				(
					await use({
						op: "commitEffect",
						app,
						snapshot,
						ref,
						operation: "send",
					})
				).status,
			),
		);
	}
});

it("archive removes resumption bookmarks left after a run ends, preserving the owner's app grant", async (t) => {
	const { desk, a, grant, use } = host(t, async () => listing);
	await grant(a);
	assert.equal((await use({ op: "open", app: a })).status, "opened");
	assert.equal(
		(await desk.invoke(scope, "r1", { op: "request_user", reason: "请处理" }))
			.status,
		"needs_user",
	);
	desk.endSession("owner", false);
	assert.ok(desk.begin(scope, "next"));
	assert.equal((await use({ op: "resume" }, "next")).status, "no_checkpoint");
	assert.ok(desk.view(scope).allowed);
});

it("an unreadable security label halts before mutation and permits only a fresh lookup on a new turn", async (t) => {
	const log: string[] = [];
	const {
		a: app,
		use,
		grant,
		desk,
	} = host(t, async (cmd) => {
		log.push(cmd.op);
		if (cmd.op === "windows") return listing;
		return { status: "labelUnavailable" };
	});
	await grant(app);
	await use({ op: "open", app });
	assert.deepEqual(await use({ op: "locate", app, operation: "fill" }), {
		status: "labelUnavailable",
	});
	assert.equal((await use({ op: "candidates" })).status, "stopped");
	assert.equal(
		(await use({ op: "fill", app, snapshot, ref, text: "no" })).status,
		"stopped",
	);
	assert.deepEqual(log, ["windows", "windows", "observe"]);
	assert.ok(desk.begin(scope, "next"));
	const after = await use({ op: "resume" }, "next");
	assert.equal(after.status, "listed");
	assert.equal(after.snapshot, undefined);
	assert.equal(after.windowRef, undefined);
	assert.deepEqual(log, ["windows", "windows", "observe"]);
});
it("a missing, substituted or leaked creation receipt is unknown, never a reason to try another window", async (t) => {
	for (const reply of [
		{},
		{ windowRef: window },
		{ windowRef: snapshot },
		{ windowRef: ref },
		{ windowRef: "not-a-window" },
		{ windowRef: randomUUID(), title: "not to be disclosed" },
	]) {
		let dispatched = 0;
		const {
			a: app,
			use,
			grant,
		} = host(t, async (cmd) => {
			if (cmd.op === "windows") return listing;
			if (cmd.op === "menu")
				return {
					status: "menu",
					snapshot,
					commands: [{ ref, operation: "newDocument", label: "New" }],
				};
			dispatched++;
			return { status: "verified", ...reply };
		});
		await grant(app);
		await use({ op: "open", app });
		await use({ op: "menu", app });
		assert.deepEqual(await use({ op: "newDocument", app, snapshot, ref }), {
			status: "unknown",
		});
		assert.deepEqual(await use({ op: "windows", app }), { status: "stopped" });
		assert.equal(dispatched, 1);
	}
});
it("a parallel manual pause cannot leave a resume bookmark while an action is in flight", async (t) => {
	for (const operation of ["fill", "newDocument", "commitEffect"] as const) {
		const gate = Promise.withResolvers<unknown>();
		let calls = 0;
		const {
			a: app,
			desk,
			grant,
			use,
		} = host(t, async (cmd) => {
			if (cmd.op === "windows") return listing;
			if (cmd.op === "menu")
				return {
					status: "menu",
					snapshot,
					commands: [{ ref, label: "New", operation: "newDocument" }],
				};
			if (cmd.op === "effect")
				return { status: "effect", snapshot, ref, operation: "send" };
			if (cmd.op === "observe") return observed;
			calls++;
			return gate.promise;
		});
		await grant(app);
		await use({ op: "open", app });
		if (operation === "fill") await use({ op: "observe", app, window });
		else if (operation === "newDocument") await use({ op: "menu", app });
		else await use({ op: "effect", app, window, operation: "send" });
		const job = use(
			operation === "fill"
				? { op: "fill", app, snapshot, ref, text: "offline" }
				: operation === "newDocument"
					? { op: "newDocument", app, snapshot, ref }
					: { op: "commitEffect", operation: "send", app, snapshot, ref },
		);
		assert.equal(calls, 1);
		assert.equal((await use({ op: "candidates" })).status, "busy");
		assert.deepEqual(
			await desk.invoke(scope, "r1", {
				op: "request_user",
				reason: "请核对状态。",
			}),
			{ status: "unknown" },
		);
		gate.resolve({ status: "verified" });
		assert.deepEqual(await job, { status: "unknown" });
		assert.equal((await use({ op: "windows", app })).status, "stopped");
		assert.ok(desk.begin(scope, "fresh"));
		assert.deepEqual(await use({ op: "resume" }, "fresh"), {
			status: "no_checkpoint",
		});
		assert.equal(calls, 1);
	}
});
