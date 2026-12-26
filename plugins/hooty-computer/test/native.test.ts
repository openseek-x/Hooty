import { it } from "node:test";
import assert from "node:assert/strict";
import { tree, inventory, interaction, validBindings } from "../host/native.ts";
import { Bridge } from "../host/bridge.ts";
import { temporary } from "./setup.ts";
it("native wire accepts only bounded trees with reviewed refs and no free-form content", () => {
	const root = { parent: -1, role: "window" },
		input = { parent: 0, role: "textField", ref: "body", enabled: true },
		submit = { parent: 0, role: "button", ref: "submit", enabled: true };
	const valid = [root, input, submit];
	assert.ok(tree(valid));
	for (const malformed of [
		[],
		[input, submit],
		[root, input, { ...submit, enabled: false }],
		[root, input, { ...submit, ref: "body" }],
		[...valid, submit],
		[...valid, { role: "link", parent: 1 }],
		[...valid, { role: "webArea", parent: 0 }],
		[...valid, { role: "label", parent: 0, value: "private" }],
		[...valid, ...Array(62).fill({ role: "label", parent: 0 })],
	])
		assert.equal(tree(malformed), false);
	const info = {
		target: "draft-a",
		width: 380,
		height: 136,
		resizable: true,
		minimized: false,
	};
	assert.equal(inventory([info], ["draft-a"]), true);
	assert.equal(inventory([info], ["draft-b"]), false);
	assert.equal(inventory([info, info], ["draft-a", "draft-a"]), false);
	for (const patch of [
		{ title: "secret" },
		{ width: -1 },
		{ height: 32768 },
		{ minimized: true },
	])
		assert.equal(inventory([{ ...info, ...patch }], ["draft-a"]), false);
});
it("AppKit returns an observed hierarchy with a nested label and no arbitrary window API", async (t) => {
	const bridge = new Bridge(temporary(t));
	t.after(() => bridge.close());
	assert.equal(
		(
			await bridge.send({
				op: "start",
				target: "draft-a",
				text: "synthetic",
				count: 0,
			})
		).status,
		"ready",
	);
	const view = await bridge.send({ op: "observe" });
	assert.ok(view.tree);
	assert.ok(view.id);
	assert.equal(view.tree[0].role, "window");
	const label = view.tree.find((row) => row.role === "label");
	assert.ok(label);
	assert.equal(view.tree[label.parent].role, "group");
	assert.equal(view.window?.resizable, false);
	assert.equal(
		(await bridge.send({ op: "resize", id: view.id, preset: "wide" })).status,
		"unsupported",
	);
});

it("semantic controls require exact roles, complete state and bounded page values", () => {
	const state = { selection: "normal", checked: false, page: 0, pages: 5 };
	assert.ok(interaction(state));
	for (const patch of [
		{ checked: 1 },
		{ selection: "other" },
		{ page: -1 },
		{ page: 5 },
		{ page: 0.5 },
		{ pages: 20 },
		{ value: "raw" },
	])
		assert.equal(interaction({ ...state, ...patch }), false);
	const rows = [
		{ parent: -1, role: "window" },
		...Object.entries({
			body: "textField",
			flag: "checkBox",
			normal: "radioButton",
			pages: "scrollBar",
			priority: "radioButton",
			submit: "button",
		}).map(([ref, role]) => ({ role, ref, enabled: true, parent: 0 })),
	];
	const refs = ["body", "flag", "normal", "pages", "priority", "submit"];
	assert.ok(tree(rows));
	assert.ok(validBindings(refs, rows, state));
	assert.equal(validBindings(refs, rows, undefined), false);
	assert.equal(validBindings(["body", "submit"], rows, state), false);
	assert.equal(tree(rows.slice(0, -1)), false);
	assert.equal(
		tree(
			rows.map((r) =>
				"ref" in r && r.ref === "flag" ? { ...r, role: "radioButton" } : r,
			),
		),
		false,
	);
});
