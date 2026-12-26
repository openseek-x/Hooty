import assert from "node:assert/strict";
import { it } from "node:test";
import { Activity } from "../host/activity.ts";

it("caps the ledger, ignores late results and drops aim on release, replacement or a vanished node", () => {
	const activity = new Activity(() => {});
	for (let i = 0; i < 30; i++) activity.begin("read", "done");
	assert.equal(activity.snapshot().steps.length, 12);
	const click = activity.begin("click");
	const dims = { width: 600, height: 320 };
	const rect = { x: 220, y: 290, width: 400, height: 40 };
	activity.point(click, rect, 2, 3, dims);
	assert.deepEqual(activity.snapshot().target?.rect, {
		x: 220,
		y: 290,
		width: 380,
		height: 30,
	});
	activity.point(click, undefined, 2, 3, dims);
	assert.equal(activity.snapshot().target, undefined);
	activity.point(click, rect, 2, 3, dims);
	activity.release();
	activity.finish(click, "settled");
	assert.equal(activity.snapshot().steps.at(-2)?.state, "unknown");
	assert.equal(activity.snapshot().target, undefined);
	activity.reset();
	activity.begin("grant", "done");
	activity.point(click, rect, 2, 3, dims);
	assert.equal(activity.snapshot().target, undefined);
});
