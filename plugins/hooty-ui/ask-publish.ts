// 发布前要不要问：发出去所有人都能看的就问。更新一个本来就公开的链接也算，因为新内容一样会被所有人看到。
// 只给自己或团队看的不问，除非设置里选了每条都问。

import { type Context, checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import { raiseAsAgents } from "@earendil-works/pi-roam/v1/worker";
import type { Step } from "./ask-first.ts";
import { ask, PublishArgs } from "./publish-tools.ts";
import { idIn, PUBLISH, PublishApproval, type Published, TITLE_MAX } from "./publishing.ts";

const WORDS: Step["words"] = {
	changed: "What to publish changed after a person was asked about it.",
	expired: "Nobody allowed this in time. Nothing was published.",
	closed: "The approval request was closed. Nothing was published.",
	declined:
		"The person declined to publish this. Nothing was published. Don't send it out another way: " +
		"tell them what you wanted to do, or continue without it.",
};

export function publishStep(session: SessionId) {
	return (name: string, args: Readonly<Record<string, unknown>>): Step | undefined => {
		if (name !== PUBLISH || checkValue(PublishArgs, args) !== undefined) return undefined;
		const { path, update, ...wish } = args as PublishArgs;
		return {
			what: JSON.stringify([path, update, wish.title, wish.who, wish.team, wish.days]),
			words: WORDS,
			look: async (mode, context) => {
				if (mode === "off") return undefined;
				const always = mode === "all";
				if (!always && wish.who !== undefined && wish.who !== "anyone") return undefined;
				if (!always && wish.who === undefined && (update === undefined || path === undefined)) return undefined;
				let now: Published | undefined;
				if (update !== undefined) {
					try {
						now = await published(session, update, context);
					} catch (error) {
						context.abortSignal?.throwIfAborted();
						return { block: `Nothing was published. ${error instanceof Error ? error.message : String(error)}` };
					}
					// 没有这个链接：不用问，云端会说清楚。
					if (now === undefined) return undefined;
				}
				const who = wish.who ?? now?.who ?? "me";
				if (!always && who !== "anyone") return undefined;
				const input = {
					path: path ?? "",
					title: wish.title ?? now?.title ?? lastPart(path ?? ""),
					who,
					team: who === "team" ? (wish.team ?? now?.team ?? "") : "",
					days: wish.days ?? 0,
					update: now?.url ?? "",
				};
				return {
					raise: async (context) => {
						// 用的是主人的账号，所以只有主人能答应，一起用这个会话的人不行。
						const owner = await ask(session, (cloud, ctx) => cloud.owner(ctx), context);
						return raiseAsAgents(PublishApproval, { input, why: "", to: [owner] }, context);
					},
				};
			},
		};
	};
}

async function published(session: SessionId, link: string, context: Context): Promise<Published | undefined> {
	const { items } = await ask(session, (cloud, ctx) => cloud.list(ctx), context);
	return items.find(({ id }) => id === idIn(link));
}

function lastPart(path: string): string {
	const name = path.split(/[\\/]/).findLast((part) => part !== "" && part !== ".") ?? path;
	return Array.from(name).slice(0, TITLE_MAX).join("");
}
