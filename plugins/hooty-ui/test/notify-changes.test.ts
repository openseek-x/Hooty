// 会话的哪些变化要提醒。
import assert from "node:assert/strict";
import { it } from "node:test";
import { changesOf, type Known, type Seen } from "../notify-changes.ts";

const row = (attention: string, answeredAt: number, session = "s"): Seen => ({
	session,
	name: session.toUpperCase(),
	attention,
	answeredAt,
});

/** 一步步看过去，每一步提醒了什么。 */
function steps(...seen: readonly (readonly Seen[])[]): string[][] {
	let known: Known = new Map();
	return seen.map((rows) => {
		const next = changesOf(known, rows);
		known = next.known;
		return next.changes.map(({ kind, session }) => `${session}:${kind}`);
	});
}

it("第一次见到的只记下来，做完一次提醒一次", () => {
	assert.deepEqual(steps([row("none", 5)], [row("working", 5)], [row("none", 9)], [row("none", 9)]), [
		[],
		[],
		["s:done"],
		[],
	]);
});

it("新开的会话第一次就在做，做完也提醒", () => {
	assert.deepEqual(steps([], [row("working", 0)], [row("none", 3)]), [[], [], ["s:done"]]);
});

it("先停下来、回答后到，也只提醒一次", () => {
	assert.deepEqual(steps([row("working", 1)], [row("none", 1)], [row("none", 4)]), [[], [], ["s:done"]]);
});

it("自己点了停止，不提醒", () => {
	assert.deepEqual(steps([row("working", 1)], [row("none", 1)]), [[], []]);
});

it("出错提醒一次，重试再出错再提醒", () => {
	assert.deepEqual(
		steps([row("working", 1)], [row("failed", 1)], [row("failed", 1)], [row("working", 1)], [row("failed", 1)]),
		[[], ["s:failed"], [], [], ["s:failed"]],
	);
});

it("打开页面时已经出错的不补发，几个会话各算各的", () => {
	assert.deepEqual(
		steps([row("failed", 1, "a"), row("working", 1, "b")], [row("failed", 1, "a"), row("none", 2, "b")]),
		[[], ["b:done"]],
	);
});
