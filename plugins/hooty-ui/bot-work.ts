// 建议只来自已完成的一轮。来源、处理者和文稿的身份均由服务端确定，页面不提交正文来采纳。
import {
	arr,
	type Brand,
	bool,
	int,
	listOf,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	ThingId,
	union,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { approaches, BotId, MAIN, Participant, type PublicBot } from "./bots.ts";
import { hooty } from "./plugin.ts";

export const PAPER_LIMIT = 100_000;
export const Paper = obj({ revision: int({ min: 0 }), text: str({ max: PAPER_LIMIT }) });
export type Paper = Static<typeof Paper>;
export const emptyPaper: Paper = { revision: 0, text: "" };
export const joinPaper = (text: string, addition: string) => (text ? `${text}\n\n${addition}` : addition);

export type Edit =
	| { kind: "append"; text: string; last: string }
	| { kind: "edit"; text: string; revision: number; last?: string };

export function addToDraft(previous: Edit | undefined, answer: { key: string; markdown: string }): Edit {
	if (previous?.last === answer.key) return previous;
	const text = joinPaper(previous?.text ?? "", answer.markdown);
	return previous?.kind === "edit"
		? { ...previous, text, last: answer.key }
		: { kind: "append", text, last: answer.key };
}

export function afterSave(current: Edit | undefined, submitted: Edit, saved: Paper): Edit | undefined {
	if (current === submitted) return undefined;
	// 只推进基于本次提交继续追加的草稿，不修改随后从其他页面版本建立的草稿。
	if (
		current?.kind === "edit" &&
		submitted.kind === "edit" &&
		current.revision === submitted.revision &&
		current.text.startsWith(submitted.text)
	)
		return { ...current, revision: saved.revision };
	return current;
}

export const Byline = obj({ entry: int(), bot: BotId, name: str({ min: 1, max: 60 }) });
const Scope = obj({ person: PersonId, thing: ThingId });
const Access = obj({ home: union([BotId, nul()]), write: bool() });
export const Notebook = hooty.remote("bot-notebook", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: Scope,
	state: {
		bylines: listOf(Byline),
		access: whileFollowed(union([Access, nul()])),
		paper: whileFollowed(union([Paper, nul()])),
	},
	methods: { save: method(Paper, Paper) },
});

export type Ticket = Brand<string, "hooty.ui.suggestion">;
export const Ticket = str<Ticket>();
export const Pending = obj({ ticket: Ticket, bot: BotId });
export type Pending = Static<typeof Pending>;
export const Discoveries = hooty.remote("bot-discoveries", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: { pending: listOf(Pending) },
});
export const Suggestion = obj({
	bot: BotId,
	approach: oneOf(...approaches),
	items: arr(str(), { min: 1 }),
	ready: bool(),
});
export type Suggestion = Static<typeof Suggestion>;
export const Card = obj({ session: SessionId, suggestion: Suggestion, write: bool() });
export type Card = Static<typeof Card>;
export const Review = obj({
	home: SessionId,
	action: oneOf("list", "adopt", "dismiss"),
	locale: oneOf("en", "zh-Hans", "zh-Hant"),
});
export const Discover = hooty.remote("bot-discovery", {
	version: 1,
	params: { ticket: Ticket },
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, session: SessionId, thing: ThingId, entry: int() }),
	state: { card: whileFollowed(union([Card, nul()])) },
	methods: { review: method(Review) },
});

// 工作进程只能就自己会话内的真人消息上报候选。服务端复查消息作者、回答者和当前受众。
export const Candidate = obj({
	shared: opt(arr(Participant)),
	author: PersonId,
	entry: int({ min: 1 }),
	selected: BotId,
	name: union([str({ min: 1, max: 60 }), nul()]),
	text: str({ max: PAPER_LIMIT }),
});
export const Withdraw = obj({ from: int({ min: 1 }), through: int({ min: 1 }) });
export const FollowUp = hooty.remote("bot-follow-up", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { offer: method(Candidate), withdraw: method(Withdraw) },
});

const signals = {
	organize:
		/待办|待辦|记得|記得|我来|我來|负责|負責|跟进|跟進|还要|還要|今天|明天|后天|後天|下周|下週|[周週][一二三四五六日天]|前完成|下次|务必|務必|\b(?:tomorrow|next week|to[- ]do|follow up)\b/iu,
	ask: /还没定|還沒定|待确认|待確認|没想好|沒想好|不确定|不確定|是否|拿不准|\b(?:undecided|not decided|unsure|to be confirmed)\b/iu,
	explore: /想试|想試|灵感|靈感|不如|要不|也许|也許|点子|點子|想法|试试|試試|\b(?:idea|want to try|what if)\b/iu,
};
export const hasSignal = (text: string) => Object.values(signals).some((pattern) => pattern.test(text));
const cancel =
	/已完成|已取消|取消了|不用|不需要|别再|別再|算了|不办了|不辦了|作废|作廢|\b(?:cancelled|canceled|already done|never mind)\b/iu;
// 「想两个不需要道具的开场」限定要找的方案。只排除修饰词，仍检查同一句里的取消指令。
const condition =
	/(?:想|挑|选|選|找|给我|給我|推荐|推薦|提供|设计|設計|构思|構思)(?:出|要)?(?:[一二两兩三四五六七八九十几幾\d]+[个個种種份套条條])?(?:完全)?(?:不需要|不用)(?=.+的)/gu;
const trailing =
	/^(?:不用了|不需要了|取消了|已取消|已完成|算了|别办了|不用办了|不办了|作废|never mind|cancelled|canceled)$/iu;
const names = /^((?:@[^\s，。；！？、,;:!?]+\s*)+)/u;

export function cancellation(text: string) {
	if (/^(?:都|全部|全都)(?:不用了|不需要了|取消了|已取消|已完成|算了|作废|作廢)$/u.test(text)) return "all";
	if (trailing.test(text)) return "last";
	return cancel.test(text.replace(condition, "")) ? "item" : undefined;
}

/** 取消只作用于本句。删去句首否定项时，留下仍然负责后续事项的人名。 */
export function outstanding(text: string) {
	return text.split(/[\n。；;！？!?]+|\.(?:\s|$)/u).flatMap((sentence) => {
		const clauses = sentence
			.split(/[，,]/u)
			.map((part) => part.trim())
			.filter(Boolean);
		const who = clauses[0]?.match(names)?.[1]?.trim();
		const kept: string[] = [];
		for (const clause of clauses) {
			const drop = cancellation(clause);
			if (drop === "all") kept.length = 0;
			else if (drop === "last") kept.pop();
			else if (!drop) kept.push(clause);
		}
		if (kept.length === 1 && kept[0] === who) return [];
		if (kept[0] === who && kept.length > 1) kept.shift();
		if (who && kept[0] && !kept[0].startsWith("@")) kept[0] = `${who} ${kept[0]}`;
		return kept;
	});
}

type Specialist = Pick<PublicBot, "bot" | "approach">;
export function suggest(
	text: string,
	selected: BotId,
	members: readonly Specialist[],
	home: boolean,
): Suggestion | undefined {
	const parts = outstanding(text);
	for (const approach of ["organize", "explore", "ask"] as const) {
		const items = parts.filter((part) => signals[approach].test(part));
		if (!items.length) continue;
		const specialist = members.find(
			(item) => item.approach === approach && (selected === MAIN || item.bot === selected),
		);
		if (selected !== MAIN && !specialist) continue;
		const bot = home ? selected : (specialist?.bot ?? MAIN);
		return { bot, approach, items, ready: approach !== "ask" };
	}
	return undefined;
}

export const heading = { organize: "workPlan", ask: "workConfirm", explore: "workIdeas" } as const;
export function draftOf(item: Suggestion, tip: string) {
	const list = item.items.map((line, i) => `${String(i + 1)}. ${line.replace(/(^|\s)@(?=\S)/gu, "$1")}`).join("\n");
	return item.approach === "explore" ? joinPaper(list, tip) : list;
}
