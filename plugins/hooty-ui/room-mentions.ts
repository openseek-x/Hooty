// 先识别点名和分工，再判定每个事项是否还要做。无法唯一匹配时绝不改发给作者。

import type { PersonId } from "@earendil-works/pi-roam/v1";
import { cancellation, hasSignal, suggest } from "./bot-work.ts";
import { type BotId, folded, MAIN, type PublicBot } from "./bots.ts";
import type { Assignment } from "./dispatch.ts";
import type { Participant, RoomInfo } from "./room.ts";

type Roster = Pick<RoomInfo, "bots" | "people" | "team">;
type Choice = { name: string; bot?: BotId };
const boundary = /^(?:$|[\s，。！？、；：,;:!?])/u;
const emails = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;
function hit(tail: string, name: string) {
	return !!name && folded(tail.slice(0, name.length)) === folded(name) && boundary.test(tail.slice(name.length));
}
function unique({ bots, people }: Pick<Roster, "people" | "bots">, name: string) {
	const key = folded(name);
	return (
		!!key &&
		!["全体", "全體", "所有人", "everyone", "all"].includes(key) &&
		[...people, ...bots].filter((p) => folded(p.name) === key).length === 1
	);
}
export function options(room: Roster, text: string, caret: number) {
	const prefix = text.slice(0, caret);
	const at = prefix.lastIndexOf("@");
	if (at < 0 || /[\w.+-]$/u.test(prefix.slice(0, at))) return [];
	const query = prefix.slice(at + 1).toLowerCase();
	const rows = [...(at === 0 ? room.bots : []), ...(room.team ? room.people : [])];
	return rows.filter((p) => folded(p.name).startsWith(query) && unique(room, p.name));
}
export function pick(text: string, caret: number, choice: Choice) {
	const at = text.slice(0, caret).lastIndexOf("@");
	const start = `${text.slice(0, at)}@${choice.name} `;
	return { text: start + text.slice(caret), caret: start.length };
}
export function addressed(room: Roster, input: string, selected?: BotId) {
	const text = input.trim();
	const matches = text.startsWith("@")
		? room.bots.filter((b) => hit(text.slice(1), b.name) && unique(room, b.name))
		: [];
	const bot = matches.length === 1 ? matches[0] : undefined;
	return {
		bot: bot?.bot ?? selected,
		text: bot ? text.slice(bot.name.length + 1).replace(/^[\s,，：:、]+/u, "") : text,
	};
}
export function mentioned(room: Pick<Roster, "people" | "bots">, text: string) {
	const people = new Map<PersonId, Participant>();
	for (const tail of text.replace(emails, "").split("@").slice(1)) {
		const matches = room.people.filter((p) => hit(tail, p.name));
		const member = matches[0];
		if (matches.length !== 1 || !member || !unique(room, member.name)) return undefined;
		people.set(member.person, member);
	}
	return [...people.values()];
}
// 已发消息的目标由服务端保存。称呼失效、重名或指向另一人时不能按新名字改发。
export function sameAudience(
	room: Pick<Roster, "people" | "bots">,
	line: { text: string; mentions: PersonId[]; structured?: boolean },
) {
	if (!line.mentions.length) return true;
	if (line.structured) return line.mentions.every((id) => room.people.some((p) => p.person === id));
	const current = mentioned(room, line.text);
	return current?.length === line.mentions.length && current.every((p, i) => line.mentions[i] === p.person);
}
// 自动派工也会点名没有写在原文里的负责人，必须逐一核对保存的称呼和编号。
export function sameRecipients(
	room: Pick<Roster, "people" | "bots">,
	job: Pick<Assignment, "targets" | "recipients">,
	structured = false,
) {
	return job.targets.every((target, i) =>
		room.people.some(
			(p) => p.person === target && p.name === job.recipients[i] && (structured || unique(room, p.name)),
		),
	);
}
const lead = /^(?:(?:请让|請讓|请|請|麻烦|麻煩|由|让|讓|今天|明天|后天|後天|(?:下)?[周週][一二三四五六日天])\s*)+/u;
const action =
	/^(?:[来來]?负责|[来來]?負責|[来來]?跟[进進]|交|核对|核對|确认|確認|写|寫|发布|發佈|发|發|准备|準備|整理|校对|校對|提交|审核|審核|处理|處理)/u;
function assigned(room: Roster, text: string, author: Participant) {
	const names = mentioned(room, text);
	if (!names) return undefined;
	const part = text.replace(lead, "");
	if (part.startsWith("@")) return names;
	if (/^(?:把|将|將|帮我|幫我|一起|记得|記得|别忘|別忘|要把|需要|交给|交給)/u.test(part)) return names;
	const subject = part.match(
		/^(.{1,32}?)(?=\s*(?:[来來]?负责|[来來]?負責|[来來]?跟[进進]|今天|明天|后天|後天|[周週][一二三四五六日天]))/u,
	)?.[1];
	// 日期后也可以直接跟主语。没有主语的「明天交稿」沿用本句负责人。
	const beforeVerb = part.match(
		/^([\p{L}\d、]{1,32}?)(?=交|核对|核對|确认|確認|写|寫|发布|發佈|发|發|准备|準備|整理|校对|校對|提交|审核|審核|处理|處理)/u,
	)?.[1];
	const raw = subject ?? (part !== text && !action.test(part) ? beforeVerb : undefined);
	if (!raw || action.test(part) || /^(?:只|再|一起|还要|還要|要|先|必须|必須|记得|記得|请|請|按时|按時)$/u.test(raw))
		return names;
	if (/^(我|我来|我來|自己|本人)$/u.test(raw)) return [author];
	const recipients = new Set<Participant>();
	for (const name of raw.split(/、|和|与|與/u)) {
		const match = room.people.find((p) => folded(name) === folded(p.name));
		if (!match || !unique(room, match.name)) return undefined;
		recipients.add(match);
	}
	return [...recipients];
}

// 连续点名共用一项。两个点名之间已经有待办时，后一个点名开启下一项。
function separateTasks(sentence: string) {
	const parts = sentence.split(/[\s、]+(?=@)/u);
	return parts
		.map((part, i) => {
			if (i === 0) return part;
			const before = parts[i - 1]!;
			return (hasSignal(before) && hasSignal(part) ? "，" : " ") + part;
		})
		.join("");
}
// 「开场点子两行」只约束篇幅。没有指定负责人时，不能仅凭这里的「点子」给作者再派一项。
const ideaLength =
	/(?:点子|點子|想法|灵感|靈感)\s*(?:(?:最多|至多|不超过|不超過|限)\s*)?[\d一二两兩三四五六七八九十百千]+\s*(?:行|字|句|段)(?:以内|以內)?$/u;
export function proposal(room: Roster, author: Participant, text: string) {
	if (!room.bots.some((b) => b.bot === MAIN) || /[?？]|[吗嗎呢][。！!]*$/u.test(text.trim())) return;
	const actions: { line: string; who: Participant[] }[] = [];
	for (const rawSentence of text.split(/[\n。；;！？!?]+|\.(?:\s|$)/u)) {
		const sentence = separateTasks(rawSentence);
		let who: Participant[] = [];
		const start = actions.length;
		for (const raw of sentence.split(/[，,]/u)) {
			const clause = raw.trim();
			const explicit = assigned(room, clause, author);
			if (!explicit) return undefined;
			if (explicit.length) who = explicit;
			else if (/^我(?:来|來|负责|負責|明天)/u.test(clause)) who = [author];
			const line = clause.replace(/^(@[^\s，。；！？、,;:!?]+\s*)+/u, "").trim();
			const drop = cancellation(line);
			if (drop === "all") actions.length = start;
			else if (drop === "last" && actions.length > start) {
				const last = actions.at(-1)!;
				if (!explicit.length || explicit.some((p) => last.who.includes(p))) actions.pop();
			} else if (!drop && hasSignal(who.length ? line : line.replace(ideaLength, ""))) {
				actions.push({ line, who: who.length ? who : [author] });
			}
		}
	}
	const targets = new Set<PersonId>();
	const body = actions.map(({ line }) => line).join("\n");
	const offer = suggest(body);
	if (!offer || offer.approach === "explore") return;
	// 团队里单纯报自己的安排无需再点名本人。有分工或新的阻碍时才跟进。
	if (
		room.team &&
		actions.length === 1 &&
		actions[0]!.who.every((p) => p.person === author.person) &&
		offer.ready &&
		!mentioned(room, text)?.length
	)
		return;
	const rows = actions.map(({ line, who }) => {
		const names = who.map((p) => {
			targets.add(p.person);
			return `@${p.name}`;
		});
		return `${names.join(" ")} · ${line}`;
	});
	if (!rows.length || actions.some(({ who }) => who.some((p) => !unique(room, p.name)))) return;
	return {
		bot: offer.bot,
		approach: offer.approach,
		text: rows.join("\n"),
		mentions: [...targets],
		state: offer.ready ? ("ready" as const) : ("ask" as const),
	};
}
export function planTurn(
	room: Roster,
	author: Participant,
	input: string,
	privately: boolean,
	selected?: BotId,
	explicit?: PersonId[],
) {
	const { bot, text } = explicit ? { bot: selected, text: input.trim() } : addressed(room, input, selected);
	let offer = bot || privately ? undefined : proposal(room, author, text);
	// 脚本不按昵称扩展通知范围。没有点名时，只允许跟进作者自己的事项。
	if (
		explicit &&
		offer &&
		offer.mentions.some((id) => (explicit.length ? !explicit.includes(id) : id !== author.person))
	)
		offer = undefined;
	const replies: PublicBot[] = bot
		? room.bots.filter((b) => b.bot === bot)
		: privately
			? room.bots.slice(0, 1)
			: room.team
				? []
				: room.bots.filter((b) => b.bot !== offer?.bot);
	return {
		text,
		bot,
		replies,
		offer,
		mentions: privately ? [] : (explicit ?? mentioned(room, text)?.map((p) => p.person) ?? []),
	};
}
