import { it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Bridge } from "../host/bridge.ts";
import { Desk, scopeOf } from "../host/desk.ts";
import type { Action } from "../contract.ts";
import { temporary } from "./setup.ts";

const scope = scopeOf("local", "1"),
	other = scopeOf("local", "2");
function create(t: TestContext, timeout?: number) {
	const desk = new Desk(temporary(t), timeout);
	t.after(() => desk.dispose());
	desk.begin(scope, "a");
	desk.begin(other, "b");
	const view = () => desk.view(scope);
	const edit = (text: string) =>
		desk.owner(scope, { op: "edit", revision: view().revision, text });
	const observe = (run = "a") => desk.invoke(scope, run, { op: "observe" });
	const act = (snapshot: string, action: Action) =>
		desk.invoke(scope, "a", { op: "act", snapshot, action });
	const decide = (id: string, approve = true) =>
		desk.owner(scope, { op: "decide", id, approve });
	const review = async () => {
		for (let i = 0; i < 200; i++) {
			const pending = view().review;
			if (pending) return pending;
			await delay(10);
		}
		throw Error("missing review");
	};
	return { desk, view, edit, observe, act, decide, review };
}
it("owner works directly; no grant until owner allows the app; only one writer", async (t) => {
	const { desk, edit, observe, act, view } = create(t);
	assert.equal(edit("本人"), "ok");
	assert.deepEqual(await observe(), { status: "needs_grant" });
	assert.equal(desk.owner(scope, { op: "enable" }), "ok");
	const first = await observe();
	assert.equal(first.text, "本人");
	assert.equal(
		(await desk.invoke(other, "b", { op: "observe" })).status,
		"busy",
	);
	desk.owner(other, { op: "stop" });
	assert.equal(
		(await act(first.snapshot!, { kind: "append", text: " + 新增" })).status,
		"verified",
	);
	assert.equal(view().text, "本人 + 新增");
	assert.equal(desk.view(other).text, "");
	assert.equal(
		(await act(first.snapshot!, { kind: "append", text: " + 新增" })).status,
		"stale",
	);
});
it("a human edit wins over a stale write and invalidates a pending overwrite without a takeover", async (t) => {
	const { desk, edit, observe, act, view, review, decide } = create(t);
	desk.owner(scope, { op: "enable" });
	const first = await observe();
	assert.equal(
		first.status,
		"observed",
		"expected a valid observation before testing stale edits: " + first.status,
	);
	assert.ok(first.snapshot);
	edit("本人手动修改");
	assert.equal(
		(await act(first.snapshot!, { kind: "append", text: "旧计划" })).status,
		"stale",
	);
	const next = await observe();
	assert.equal(next.text, "本人手动修改");
	const pending = act(next.snapshot!, { kind: "replace", text: "新内容" });
	const r = await review();
	assert.deepEqual(
		[r.kind, r.recipient, r.before, r.body],
		["replace", "draft-a", "本人手动修改", "新内容"],
	);
	edit("本人再次修改");
	assert.equal(decide(r.id), "stale");
	assert.equal((await pending).status, "stale");
	assert.equal(view().text, "本人再次修改");
	assert.equal((await observe()).text, "本人再次修改");
});
it("stopping cancels only this run, rejects late reads and does not require a handback or new app grant", async (t) => {
	const { desk, observe, view } = create(t);
	desk.owner(scope, { op: "enable" });
	const pending = observe();
	desk.owner(scope, { op: "stop" });
	assert.deepEqual(await pending, { status: "stopped" });
	assert.equal((await observe()).status, "stopped");
	assert.equal(view().allowed, true);
	assert.ok(desk.begin(scope, "next"));
	desk.end(scope, "a");
	assert.equal((await observe("next")).status, "observed");
});
it("archiving cancels all conversations and pending consent in one session; deletion forgets its state", async (t) => {
	const { desk, observe, act, edit, view, review, decide } = create(t);
	const sibling = scopeOf("local-2", "1");
	assert.ok(desk.begin(sibling, "c"));
	desk.owner(scope, { op: "enable" });
	edit("原稿");
	const { snapshot } = await observe();
	assert.ok(snapshot);
	const pending = act(snapshot, { kind: "submit" });
	const consent = await review();
	desk.endSession("local", false);
	assert.equal((await pending).status, "stopped");
	assert.equal(decide(consent.id), "stale");
	assert.equal((await observe()).status, "stopped");
	assert.equal(desk.view(other).running, false);
	assert.equal(view().text, "原稿");
	assert.equal(view().receipt, 0);
	assert.equal(
		(await desk.invoke(sibling, "c", { op: "observe" })).status,
		"observed",
	);
	desk.endSession("local", true);
	desk.endSession("local", true);
	assert.equal(view().text, "");
	assert.deepEqual(view().events, []);
	assert.equal(desk.view(sibling).running, true);
	assert.equal(desk.view(sibling).allowed, true);
});
it("a manual step ends access for the current execution without pausing the device", async (t) => {
	const { desk, observe, view } = create(t);
	desk.owner(scope, { op: "enable" });
	await observe();
	assert.equal(
		(
			await desk.invoke(scope, "a", {
				op: "request_user",
				reason: "请本人完成验证",
			})
		).status,
		"needs_user",
	);
	assert.equal((await observe()).status, "stopped");
	assert.equal(view().notice, "请本人完成验证");
	assert.equal(
		(await desk.invoke(other, "b", { op: "observe" })).status,
		"observed",
	);
});
it("approval is per exact action and content; revoking invalidates pending and old runs across conversations", async (t) => {
	const { desk, edit, observe, act, view, review, decide } = create(t);
	desk.owner(scope, { op: "enable" });
	edit("草稿");
	for (const approve of [false, true]) {
		const pending = act((await observe()).snapshot!, { kind: "submit" });
		const r = await review();
		assert.deepEqual([r.recipient, r.body], ["offline-inbox", "草稿"]);
		assert.equal(
			desk.owner(other, { op: "decide", id: r.id, approve: true }),
			"stale",
		);
		assert.equal(decide(r.id, approve), approve ? "approved" : "declined");
		assert.equal(decide(r.id), "stale");
		assert.equal((await pending).status, approve ? "verified" : "declined");
		assert.equal(view().receipt, Number(approve));
	}
	const pending = act((await observe()).snapshot!, { kind: "submit" });
	const r = await review();
	desk.owner(scope, { op: "revoke" });
	assert.equal((await pending).status, "stopped");
	assert.equal(decide(r.id), "stale");
	assert.equal((await observe()).status, "needs_grant");
	desk.owner(scope, { op: "enable" });
	assert.equal((await observe()).status, "stopped");
	assert.equal(
		(await desk.invoke(other, "b", { op: "observe" })).status,
		"stopped",
	);
});
it("changing targets invalidates old work and never reuses an expired review", async (t) => {
	const { desk, edit, observe, act, view } = create(t, 20);
	desk.owner(scope, { op: "enable" });
	edit("A");
	const first = await observe();
	desk.owner(scope, { op: "select", target: "draft-b" });
	edit("B");
	assert.equal(
		(await act(first.snapshot!, { kind: "submit" })).status,
		"stale",
	);
	const current = await observe();
	assert.equal(current.text, "B");
	assert.equal(
		(await act(current.snapshot!, { kind: "replace", text: "晚到" })).status,
		"expired",
	);
	assert.equal(view().text, "B");
	desk.owner(scope, { op: "select", target: "draft-a" });
	assert.equal(view().text, "A");
});

for (const change of ["size", "hierarchy"])
	it(`overwrite re-check refuses changed ${change} even with unchanged text`, async (t) => {
		const { desk, edit, observe, act, review, decide, view } = create(t);
		desk.owner(scope, { op: "enable" });
		edit("原文");
		const first = await observe();
		assert.ok(first.snapshot);
		assert.ok(first.window);
		assert.ok(first.tree);
		const original = Bridge.prototype.send;
		let dispatched = false;
		t.mock.method(
			Bridge.prototype,
			"send",
			async function (this: Bridge, req: Parameters<Bridge["send"]>[0]) {
				if (req.op === "replace") dispatched = true;
				const result = await original.call(this, req);
				if (req.op === "observe") {
					if (change === "size") result.window!.width += 10;
					else result.tree!.push({ role: "label", parent: 0 });
				}
				return result;
			},
		);
		const action = act(first.snapshot, { kind: "replace", text: "更新" });
		const item = await review();
		assert.equal(decide(item.id), "approved");
		assert.equal((await action).status, "stale");
		assert.equal(dispatched, false);
		assert.equal(view().text, "原文");
	});
