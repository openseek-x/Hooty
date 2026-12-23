// 会话的前后变化里，哪些值得提醒。纯计算，不碰页面。

/** 一个会话现在的样子：名字、在不在做、最近一次答完的时间。 */
export type Seen = {
	readonly session: string;
	readonly name: string;
	readonly attention: string;
	readonly answeredAt: number;
};

export type Change = {
	readonly kind: "done" | "failed";
	readonly session: string;
	readonly name: string;
	readonly at: number;
};

/** 每个会话上一次停下来时的样子。 */
export type Known = ReadonlyMap<string, { readonly failed: boolean; readonly answeredAt: number }>;

/**
 * 从 `known` 到 `rows` 发生了什么。第一次见到的会话只记下来，不提醒；还在做的先不动，等它停下来再比，
 * 所以“停下来”和“答完了”先后到达也不会漏。手动停掉的没有新回答，不提醒。
 */
export function changesOf(
	known: Known,
	rows: readonly Seen[],
): { readonly known: Known; readonly changes: readonly Change[] } {
	const next = new Map(known);
	const changes: Change[] = [];
	for (const { session, name, attention, answeredAt } of rows) {
		const before = known.get(session);
		if (attention === "working") {
			// 重新开始做了：之前的失败翻篇，再失败要再提醒。
			next.set(session, { failed: false, answeredAt: before?.answeredAt ?? answeredAt });
			continue;
		}
		const failed = attention === "failed";
		next.set(session, { failed, answeredAt });
		if (before === undefined) continue;
		if (failed && !before.failed) changes.push({ kind: "failed", session, name, at: answeredAt });
		else if (!failed && answeredAt > before.answeredAt) changes.push({ kind: "done", session, name, at: answeredAt });
	}
	return { known: next, changes };
}
