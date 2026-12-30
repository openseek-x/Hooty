// 只记录本轮实际触达的对象和动作，供下一次模型请求及最终回传复核。并行群回复按父任务和步骤分开。
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	defineDoc,
	defineDocFamily,
	type EntryId,
	type HookApi,
	LiveDoc,
	type TaskId,
	type ToolExecutionApi,
} from "@earendil-works/pi-roam/v1/worker";
import type { Operation, Origin } from "./bot-access.ts";
import { hooty } from "./plugin.ts";

const current = defineDoc<{ first: EntryId | null; operations: Operation[] }>({
	kind: hooty.id("turn-resources"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ first: null, operations: [] }),
	checkpointWhen: () => true,
});
export const calls = defineDocFamily<{ operations: Operation[] }, null>({
	kind: hooty.id("group-resources"),
	version: 1,
	scope: "task",
	family: true,
	initial: () => ({ operations: [] }),
	checkpointWhen: () => false,
});
export const parentTask = hooty.id("parent-task");
export const stepKey = (origin: Exclude<Origin, { kind: "chat" }>) =>
	origin.kind === "room" ? origin.job : `${origin.job}-${origin.attempt}-${origin.step}`;

export async function touched(api: HookApi, context: Context) {
	const run = (await api.snapshot(LiveDoc, api.conversationId, context))?.run;
	if (!run?.first) return [];
	const record = await api.snapshot(current, api.conversationId, context);
	return record?.first === run.first ? record.operations : [];
}
export async function recordTarget(api: ToolExecutionApi, origin: Origin, op: Operation, context: Context) {
	const parent = await api.memo<TaskId>(parentTask, context);
	await api.commit(async (tx) => {
		if (parent && origin.kind !== "chat") {
			const record = await tx.doc(calls, parent, stepKey(origin), null);
			record.operations.push(op);
			return;
		}
		const first = (await tx.doc(LiveDoc, api.conversationId)).run?.first;
		if (!first) throw new Error("hooty: no active Bot request");
		const record = await tx.doc(current, api.conversationId);
		if (first !== record.first) {
			record.first = first;
			record.operations = [];
		}
		record.operations.push(op);
	}, context);
}
