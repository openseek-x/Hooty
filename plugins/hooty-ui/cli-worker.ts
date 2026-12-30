// 探查与停止共享同一份提交记录。正文只在查详情时读取，且先核对会话的编辑和回退范围。
import {
	allow,
	type Context,
	constant,
	contribute,
	deny,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
	SessionRequestWrites,
	until,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputScope } from "@earendil-works/pi-roam/v1/harness";
import {
	type CommitObservation,
	type ConversationId,
	type HookApi,
	InboxDoc,
	type InboxState,
	LiveDoc,
	type SubmissionId,
	type TaskId,
	type Tx,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessSettings,
	type OpenHarness,
	type RunSettings,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Revisions } from "@earendil-works/pi-roam/v1/worker/sessions";
import { ASKED, type Asked } from "./ask-first.ts";
import { SessionBrief } from "./bots.ts";
import { CliReports, CliTurn, type Snapshot, type Turn } from "./cli-turn.ts";
import { hooty } from "./plugin.ts";

export const prefix = "hooty-cli:";
const request = (ticket: string) => prefix + ticket;
export async function requestedTicket(open: OpenHarness | undefined, api: HookApi, ctx: Context) {
	if (!open) return;
	const input = (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run?.inputs[0];
	if (input === undefined) return;
	const record = await open.durable.commit((tx) => tx.submission(input), ctx);
	if (record?.type === "input" && record.requestId?.startsWith(prefix))
		return { ticket: record.requestId.slice(prefix.length), entry: record.entry };
}

type Inspection = Turn & {
	queued?: SubmissionId;
	run?: { task: TaskId; approvals: Asked["request"][]; shared: boolean };
};
async function readTurn(
	tx: Tx,
	id: ConversationId,
	ticket: string,
	detail: boolean,
): Promise<Inspection | null | undefined> {
	const item = await tx.submissionByRequest(id, request(ticket));
	if (item?.type !== "input") return undefined;
	if (item.status === "queued") return { state: "queued", queued: item.id };
	const entry = item.entry;
	if (entry !== undefined) {
		// 回退只对旧记录打标，按提交号直接取答复仍能查到原文。
		const ranges = (await tx.doc(Revisions, id)).ranges;
		if (ranges.some((r) => entry <= r.through && (item.answer ?? entry) >= r.from)) return null;
	}
	const position = entry === undefined ? {} : { entry };
	if (item.status === "unanswered") {
		const state = ["aborted", "withdrawn", "stopped"].includes(item.reason) ? "stopped" : "failed";
		return { ...position, state, reason: item.reason };
	}
	if (item.status === "done") {
		const done = { entry: item.entry, state: "succeeded" as const };
		if (!detail) return done;
		const message = (await tx.entry(item.answer))?.model?.find((m) => m.role === "assistant");
		if (!message) return null;
		return {
			...done,
			result: message.content
				.filter((c) => c.type === "text")
				.map((c) => c.text)
				.join("\n"),
		};
	}
	const live = await tx.doc(LiveDoc, id);
	const run = live.run;
	if (!run?.inputs.includes(item.id)) return { ...position, state: "running" };
	const approvals: Asked["request"][] = [];
	for (const slot of [...(live.tools ?? []), ...(live.nestedTools ?? [])]) {
		if (!slot.taskId || slot.status !== "sleeping") continue;
		const asked = (await tx.task(slot.taskId))?.memos?.[ASKED] as Asked | undefined;
		if (asked) approvals.push(asked.request);
	}
	const state: Turn["state"] = (await tx.task(run.taskId))?.abortRequested
		? "stopping"
		: approvals.length
			? "waiting_approval"
			: "running";
	let shared = false;
	for (const other of run.inputs)
		if (other !== item.id && (await tx.submission(other))?.type === "input") shared = true;
	return { ...position, state, run: { task: run.taskId, approvals, shared } };
}

// 单独中止生成会留下后续输入。只在同一事务确认队首和空闲状态后继续，避免与新发言抢占下一轮。
async function continueQueue(open: OpenHarness, id: ConversationId, ctx: Context) {
	await open.ready(ctx);
	if (open.closing) return;
	const conversation = await open.durable.conversation(id, ctx);
	if (!conversation) return;
	await conversation.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		if (live.run || live.runFailure?.reason !== "aborted") return;
		const head = (await tx.doc(InboxDoc, id)).items.find((item) => item.mode !== "write");
		if (head?.mode !== "followUp" || !(await tx.submission(head.id))?.requestId?.startsWith(prefix)) return;
		await conversation.admit(tx, { type: "continue" });
	}, ctx);
}

// 提交观察器只标记发生变化的任务。由 Chord 串行合并更新，断线或重启后重新核对未完成项。
function progress(host: FacetHost<PiRoamPrincipal>) {
	contribute(host, hooty.id("cli-progress"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const harness = self.registry(SessionHarness),
			settings = self.registry(SessionSettings);
		const reports = self.get(CliReports, { session });
		const changed = self.writable(0);
		const dirty = new Map<string, number>();
		const active = new Set<string>();
		const queued = new Set<string>();
		const isolated = self.writable(true);
		const pending = new Set<ConversationId>();
		const scoped = (state: InboxState) =>
			state.items.some((item) => item.mode !== "write" && item.entry && inputScope(item.entry) !== undefined);
		// 仅在队列里有 Bot 或 CLI 交办时分轮，普通对话沿用宿主的合并设置。
		self.contribute(
			HarnessSettings,
			self.derive(
				[isolated],
				([single]): Pick<RunSettings, "followUpMode"> => (single ? { followUpMode: "one-at-a-time" } : {}),
			),
		);
		let load = true;
		const refresh = () => changed.set(changed.value + 1);
		self.onLive(async (ctx) => {
			const opened = await harness.watch(ctx);
			let observation: CommitObservation | undefined;
			function attach() {
				observation?.detach();
				queued.clear();
				pending.clear();
				active.clear();
				isolated.set(true);
				load = true;
				observation = harness.value?.durable.observeCommits({
					advance({ changes }) {
						let sync = false;
						for (const change of changes) {
							if (
								change.type === "document" &&
								change.record.kind === InboxDoc.definition.kind &&
								change.conversationId !== undefined
							) {
								// InboxDoc 的文档类型由 definition.kind 唯一确定。
								if (change.kind === "change" && scoped(change.value as InboxState))
									pending.add(change.conversationId);
								else pending.delete(change.conversationId);
								isolated.set(load || pending.size > 0 || queued.size > 0);
							}
							if (
								change.type === "submission" &&
								change.value.type === "input" &&
								change.value.requestId?.startsWith(prefix)
							) {
								const ticket = change.value.requestId.slice(prefix.length);
								if (change.value.status === "queued") queued.add(ticket);
								else queued.delete(ticket);
								if (change.value.status === "placed") active.add(ticket);
								else active.delete(ticket);
								dirty.set(ticket, changed.value + 1);
								sync = true;
							}
							if (
								active.size &&
								change.type === "task" &&
								(change.value.memos?.[ASKED] || change.value.abortRequested)
							) {
								for (const ticket of active) dirty.set(ticket, changed.value + 1);
								sync = true;
							}
						}
						if (sync) {
							isolated.set(load || pending.size > 0 || queued.size > 0);
							refresh();
						}
					},
					end() {},
				});
				refresh();
			}
			try {
				opened.start(async () => attach());
				attach();
				await untilAborted(ctx);
			} finally {
				observation?.detach();
				await opened.stop();
			}
		});
		self.on(settings, () => {
			load = true;
			refresh();
		});
		self.on(changed, async ({ value }, ctx) => {
			const open = harness.value;
			const now = settings.value;
			if (!open || open.closing || !now?.known) return;
			const id = conversationId(now.main);
			if (load) {
				let after = "";
				for (;;) {
					const page = await reports.pending({ after }, ctx);
					for (const ticket of page) if (!dirty.has(ticket)) dirty.set(ticket, value);
					if (page.length < 64) break;
					after = page.at(-1)!;
				}
			}
			const work = [...dirty.keys()];
			for (let i = 0; i < work.length; i += 64) {
				const keys = work.slice(i, i + 64);
				const items = await open.durable.commit(async (tx) => {
					const batch: Snapshot[] = [];
					for (const ticket of keys) {
						const turn = await readTurn(tx, id, ticket, false);
						if (turn !== undefined)
							batch.push({ ticket, entry: turn?.entry ?? 0, status: turn?.state ?? "withdrawn" });
					}
					return batch;
				}, ctx);
				await reports.save({ items }, ctx);
				for (const item of items) {
					if (
						load &&
						dirty.get(item.ticket) === value &&
						(item.status === "running" || item.status === "waiting_approval")
					)
						active.add(item.ticket);
				}
				for (const ticket of keys) if ((dirty.get(ticket) ?? 0) <= value) dirty.delete(ticket);
			}
			if (load) {
				const inbox = await open.durable.commit(async (tx) => {
					const found: string[] = [];
					const state = await tx.doc(InboxDoc, id);
					if (scoped(state)) pending.add(id);
					for (const item of state.items) {
						const input = await tx.submission(item.id);
						if (input?.requestId?.startsWith(prefix)) found.push(input.requestId.slice(prefix.length));
					}
					return found;
				}, ctx);
				for (const ticket of inbox) queued.add(ticket);
				load = false;
				isolated.set(pending.size > 0 || queued.size > 0);
			}
			if (queued.size && !now.ended) await continueQueue(open, id, ctx);
		});
	});
}

export function serveCliWorker(host: FacetHost<PiRoamPrincipal>) {
	progress(host);
	host.serve(
		CliTurn,
		({ session }, _p, _a, self) => {
			const harness = self.registry(SessionHarness),
				settings = self.registry(SessionSettings);
			async function current(ctx: Context) {
				const open = (await until(harness, (h) => !!h, ctx))!;
				await open.ready(ctx);
				const now = await until(settings, (s) => s !== undefined, ctx);
				if (!now?.known || open.closing) throw forbidden("hooty: session unavailable");
				return { open, main: now.main, id: conversationId(now.main), ended: now.ended };
			}
			return {
				submit: async ({ ticket, person, name, text }, ctx) => {
					const { open, main, ended } = await current(ctx);
					const access = await ctx.get(SessionBrief, { session });
					if (ended || !(await access.canSend({ person }, ctx))) throw forbidden("hooty: session not writable");
					await open.submit(
						main,
						{ text, author: { kind: "person", person, name }, requestId: request(ticket), whenBusy: "followUp" },
						ctx,
					);
					return null;
				},
				inspect: async ({ ticket, stop }, ctx): Promise<Turn | null> => {
					const {
						open: { durable },
						id,
					} = await current(ctx);
					const read = () => durable.commit((tx) => readTurn(tx, id, ticket, true), ctx);
					let item = await read();
					if (stop && item?.queued) {
						await durable.abortSubmission(item.queued, ctx, id);
						item = await read();
					}
					if (!item) return null;
					const { run, queued: _, ...turn } = item;
					if (stop && run) {
						// 升级前已经合并的输入无法单独中止，不能误停同轮其他人。
						if (run.shared) throw forbidden("hooty: inputs share this run");
						await durable.abortTask(run.task, ctx);
						for (const request of run.approvals)
							await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
						return { ...turn, state: "stopping" };
					}
					return turn;
				},
			};
		},
		{ admit: (_p, p) => constant(p.kind === "server" ? allow({}) : deny("hooty: server only")) },
	);
}
