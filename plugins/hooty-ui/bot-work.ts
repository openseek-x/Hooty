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
import { approaches, BotId, MAIN, Participant } from "./bots.ts";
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

// 日期必须和一项要做的事情连用。人名、想法、日期和语气词本身不是任务。
const time = /今天|明天|后天|後天|下周|下週|[周週][一二三四五六日天]|下次|\b(?:today|tomorrow|next week)\b/iu;
const action =
	/交(?:付|稿|初稿|校样|校樣|终稿|終稿|提纲|提綱|作业|作業|方案|材料|报告|報告|清单|清單)|发(?:给|布|出|送|稿|提纲)|發(?:給|佈|出|送|稿|提綱)|核对|核對|确认|確認|写|寫|准备|準備|整理|校对|校對|审阅|審閱|汇报|匯報|试讲|試講|出校样|出校樣|完成|跟进|跟進|负责|負責|提交|\b(?:submit|prepare|draft|send|review|deliver|present|finish|follow up)\b/iu;
const commitment =
	/(?:待办|待辦|我来|我來|负责|負責|还要|還要|务必|務必|记得|記得).+|前完成|\b(?:to[- ]do|i will|i'll)\b.+/iu;
const undecided =
	/(?:还没|還沒|尚未|没|沒|未)(?:想好|决定|決定|确认|確認|定|整理|准备|準備|完成|交)|待确认|待確認|拿不准|卡在|\b(?:undecided|not decided|not ready|to be confirmed)\b/iu;
const trial = /想(?:试|試)(?:试|試|一|几|幾|个|個|两|兩|下)|\bwant to try\b/iu;
const settled =
	/(?:已(?:经|經)?|刚刚|剛剛)(?:交|提交|写|寫|发|發|定|做好|整理|确认|確認|完成|搞定)|(?:提交|交稿|交|发|發|写好|寫好|确定|確定|搞定|做完|整理好)(?:了|啦)|\b(?:already (?:done|sent|delivered)|completed)\b/iu;
const question = /[？?]|[吗嗎呢]\s*[。！!]*$|是否|有没有|有沒有|能不能|可不可以/u;

function intent(line: string) {
	if (settled.test(line) || question.test(line)) return;
	if (undecided.test(line)) return "ask";
	if ((time.test(line) || commitment.test(line)) && action.test(line)) return "organize";
	if (trial.test(line)) return "explore";
}
export const hasSignal = (line: string) => !!intent(line);

// 只有整轮只是确认收到时才补充跟进。未知回答视为已经在对话中处理，避免二次交付。
export const acknowledged = (answer: string) =>
	/^(?:好(?:的)?|(?:已)?收到(?:了)?|知道了|明白(?:了)?|了解(?:了)?|已阅|已閱|记下了|記下了|ok(?:ay)?|got it|noted|understood)[。！.!]*$/iu.test(
		answer.trim(),
	);

// 明确说出已交付的对象才结束原事项。“好了”或其他人的完成情况不能替本人销项。
export function resolvedSubject(text: string) {
	const subject = text
		.trim()
		.match(
			/^(?:我(?:的)?)?([\p{L}\d]{2,32}?)(?:已经|已經|已|刚刚|剛剛)?(?:提交|交|发送|發送|发|發|写完|寫完|定好|确认|確認|确定|確定|完成|搞定|整理好|取消)(?:了|啦)[。！!]*$/u,
		)?.[1];
	if (!subject || time.test(subject) || /^(?:我|这个|這個|那个|那個|大家|已经|已經|刚刚|剛剛|全部|都)/u.test(subject))
		return;
	return subject;
}

// 只收起能对应到单一事项的短句。提到“初稿”不能顺带收起“初稿的修改记录”。
export function sameSubject(line: string, subject: string) {
	return (
		!line.includes("\n") &&
		(line.endsWith(subject) ||
			(line.startsWith(subject) && undecided.test(line.slice(subject.length))) ||
			line.includes(`把${subject}发出`) ||
			line.includes(`把${subject}發出`))
	);
}

const cancel =
	/已完成|已取消|取消了|不用|不需要|别再|別再|算了|不办了|不辦了|作废|作廢|\b(?:cancelled|canceled|already done|never mind)\b/iu;
// 「想两个不需要道具的开场」限定要找的方案。只排除修饰词，仍检查同一句里的取消指令。
const condition =
	/(?:想|挑|选|選|找|给我|給我|推荐|推薦|提供|设计|設計|构思|構思)(?:出|要)?(?:[一二两兩三四五六七八九十几幾\d]+[个個种種份套条條])?(?:完全)?(?:不需要|不用)(?=.+的)/gu;
const trailing =
	/^(?:不用了|不需要了|取消了|已取消|已完成|已经完成了|已經完成了|完成了|搞定了|算了|别办了|不用办了|不办了|作废|never mind|cancelled|canceled)$/iu;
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

export function suggest(text: string): Suggestion | undefined {
	if (question.test(text) || /^(?:请你|請你|帮我|幫我|麻烦你|麻煩你|你给|你給|please\b)/iu.test(text.trim())) return;
	const parts = outstanding(text);
	for (const approach of ["organize", "ask", "explore"] as const) {
		const items = parts.filter((part) => intent(part) === approach);
		if (items.length) return { bot: MAIN, approach, items, ready: approach !== "ask" };
	}
	return undefined;
}

export const heading = { organize: "workPlan", ask: "workConfirm", explore: "workIdeas" } as const;
export function draftOf(item: Suggestion) {
	return item.items.map((line, i) => `${String(i + 1)}. ${line.replace(/(^|\s)@(?=\S)/gu, "$1")}`).join("\n");
}
