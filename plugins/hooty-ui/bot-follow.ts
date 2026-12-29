// 只读本轮已落库的真人输入，不读聊天摘要、引用展开、工具结果和旧历史。
import {
	type Context,
	type PiRoamPrincipal,
	type SessionId,
	type StoreSelf,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { REVISION_ENTRY, type RevisedRange } from "@earendil-works/pi-roam/v1/sessions";
import { type CommitObservation, chord, type RunEndApi } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { FollowUp, PAPER_LIMIT, resolvedSubject, suggest } from "./bot-work.ts";
import type { BotId, Participant } from "./bots.ts";
import { MAIN } from "./bots.ts";
import { composite, discovery, PersonalDispatch } from "./dispatch.ts";
import { discoverWork } from "./dispatch-worker.ts";

async function report(
	sources: Parameters<typeof discoverWork>[1],
	session: SessionId,
	selected: BotId,
	name: string | null,
	first: RevisedRange["from"],
	api: RunEndApi,
	context: Context,
	handled: boolean,
	shared?: Participant[],
) {
	const entry = await api.entry(first, context);
	if (entry?.kind !== INPUT_ENTRY || entry.conversationId !== api.conversationId) return;
	const author = inputAuthor(entry);
	const message = entry.model?.[0];
	if (author?.kind !== "person" || message?.role !== "user" || typeof message.content === "string") return;
	const said = saidParts(message.content, entry)[0];
	const body = said?.type === "text" ? said.text.trim() : "";
	// 专属 Bot 只登记署名。只在正常回答尚未处理事项时发现新工作，已交付的消息仍能结束待办。
	const text =
		selected === MAIN && body.length <= PAPER_LIMIT && (resolvedSubject(body) || (!handled && suggest(body)))
			? body
			: "";
	if (!text && !name) return;
	if (/^@Hooty(?:\s|[，,、：:]|$)/iu.test(body)) return;
	if (selected === MAIN && (discovery(text) || (shared && text.startsWith("@") && composite(text))))
		return discoverWork(session, sources, author.person, first, text, context, shared);
	await chord(
		async (ctx) =>
			(await ctx.get(FollowUp, { session })).offer(
				{ author: author.person, entry: first, selected, name, text, ...(shared ? { shared } : {}) },
				ctx,
			),
		context,
	);
}

/** 编辑和回退提交的是旧条目范围。先等已经在途的建议写完，再按原会话和范围撤销。 */
export function followTurns(self: StoreSelf<PiRoamPrincipal>, session: SessionId) {
	const settings = self.registry(SessionSettings);
	const harness = self.registry(SessionHarness);
	const pending = new Set<Promise<void>>();
	const removed = self.writable<RevisedRange[]>([]);
	self.onLive(async (ctx) => {
		const watch = await harness.watch(ctx);
		let subscription: CommitObservation | undefined;
		function attach() {
			subscription?.detach();
			subscription = harness.value?.durable.observeCommits({
				advance({ changes }) {
					for (const change of changes) {
						if (change.type !== "entry" || change.value.kind !== REVISION_ENTRY) continue;
						const now = settings.value;
						if (now?.known && conversationKey(change.value.conversationId) === now.main) {
							// 标记来自会话插件在本地提交的不可变修订条目。
							removed.set([...removed.value, change.value.data as RevisedRange]);
						}
					}
				},
				end() {},
			});
		}
		try {
			watch.start(async () => attach());
			attach();
			await untilAborted(ctx);
		} finally {
			subscription?.detach();
			await watch.stop();
		}
	});
	self.on(removed, async ({ value: ranges }, ctx) => {
		if (!ranges.length) return;
		// 生成异常交给 Durable 的 onRunEnd 报告，不能阻止另一条消息的回退。
		await Promise.allSettled(pending);
		const feed = await ctx.get(FollowUp, { session });
		const dispatch = await ctx.get(PersonalDispatch, { session });
		for (const range of ranges) {
			await dispatch.withdraw(range, ctx);
			await feed.withdraw(range, ctx);
		}
		removed.set(removed.value.slice(ranges.length));
	});
	return async (
		selected: BotId,
		name: string | null,
		first: RevisedRange["from"],
		api: RunEndApi,
		context: Context,
		handled: boolean,
		shared?: Participant[],
	) => {
		const send = report({ settings, harness }, session, selected, name, first, api, context, handled, shared);
		pending.add(send);
		try {
			await send;
		} finally {
			pending.delete(send);
		}
	};
}
