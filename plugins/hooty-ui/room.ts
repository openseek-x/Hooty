// 公开讨论、成员自己的分支和文稿分别订阅。客户端不能指定作者、回复内容或带回的目标群。
import {
	arr,
	bool,
	listOf,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	ThingId,
	union,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { PAPER_LIMIT } from "./bot-work.ts";
import { BotId, PublicBot, PublicProfile } from "./bots.ts";
import { hooty } from "./plugin.ts";

// 群名可编辑。仅取创建时附加的最后一段短号，名称本身也可能包含分隔符。
export function roomParts(title: string) {
	const index = title.lastIndexOf(" · ");
	return { name: title.slice(0, index), code: title.slice(index + 3) };
}

import { Participant } from "./bots.ts";
export { Participant };

export const Definition = obj({ title: str(), people: arr(PersonId), bots: arr(PublicBot) });
export type Definition = Static<typeof Definition>;
export const RoomInfo = obj({
	title: str(),
	team: bool(),
	bots: arr(PublicBot),
	people: arr(Participant),
	me: PersonId,
	send: bool(),
	write: bool(),
	editBots: opt(bool()),
	readOnly: opt(arr(PersonId)),
});
export type RoomInfo = Static<typeof RoomInfo>;
export const Body = str({ min: 1, max: PAPER_LIMIT });
const id = str({ min: 1, max: 80 });
const line = { id, text: str(), author: Participant, mentions: arr(PersonId) };
const post = {
	...line,
	kind: oneOf("post"),
	target: opt(BotId),
	quote: opt(str()),
	quoteId: opt(id),
	returned: opt(bool()),
};
const reply = { ...line, kind: oneOf("reply"), bot: BotId, source: id };
const note = obj({ ...line, kind: oneOf("excerpt", "return", "note") });
const offer = obj({
	...line,
	kind: oneOf("offer"),
	bot: BotId,
	source: id,
	state: oneOf("ask", "ready", "added", "dismissed"),
	approach: oneOf("explore", "organize", "ask"),
});
const states = ["waiting", "running", "done", "failed", "added"] as const;
export const LineV1 = union([obj(post), note, obj({ ...reply, state: oneOf(...states) }), offer]);
export type LineV1 = Static<typeof LineV1>;
export const Line = union([
	obj({ ...post, structured: opt(bool()) }),
	note,
	obj({ ...reply, state: oneOf(...states, "stopped") }),
	offer,
]);
export type Line = Static<typeof Line>;
// 目录只下发本人的随机票号，标题、预览和跳转目标另行检查当前会话读权。
export const Pass = obj({ ticket: id });
export const RoomIndex = hooty.remote("room-index", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: { passes: listOf(Pass) },
	methods: { more: method() },
});
export const RoomSummary = hooty.remote("room-summary", {
	version: 1,
	params: { ticket: id },
	hostAddress: () => Server(),
	admission: obj({ session: SessionId, person: PersonId }),
	state: { item: whileFollowed(union([nul(), obj({ session: SessionId, title: str(), preview: str() })])) },
});

export const Send = obj({ request: id, text: Body, bot: opt(BotId), privately: bool(), quote: opt(id) });
export type Send = Static<typeof Send>;
export const Publish = obj({ source: id, text: Body, audience: arr(Participant) });
export const Decide = obj({ source: id, action: oneOf("list", "adopt", "dismiss") });
export const Note = obj({ request: id, text: Body });
export const Recall = obj({ source: id });
export const RemoveBot = obj({ bot: BotId });
export const SaveMember = union([
	obj({ kind: oneOf("main") }),
	obj({ kind: oneOf("create"), profile: PublicProfile }),
	obj({ kind: oneOf("edit"), previous: PublicBot, profile: PublicProfile }),
]);
export const PaperAccess = obj({ person: PersonId, write: bool() });
export const Discussion = hooty.remote("discussion", {
	version: 4,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, thing: ThingId, people: arr(PersonId) }),
	state: { info: whileFollowed(RoomInfo), thread: listOf(Line), branch: listOf(Line), paper: listOf(Line) },
	methods: {
		more: method(obj({ lane: oneOf("thread", "branch", "paper") })),
		send: method(Send),
		recall: method(Recall),
		removeBot: method(RemoveBot),
		saveBot: method(SaveMember),
		paperAccess: method(PaperAccess),
		publish: method(Publish),
		decide: method(Decide),
		note: method(Note),
	},
});

// Durable 只持有随机任务号。提示和输出只在工作进程与本群的服务端对象间流转。
export const Prompt = obj({ bot: PublicBot, question: str(), quote: opt(str()), background: arr(str()) });
export type Prompt = Static<typeof Prompt>;
export const Generate = hooty.remote("room-generate", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { start: method(obj({ jobs: arr(id) })) },
});
export const Results = hooty.remote("room-results", {
	version: 3,
	params: { session: SessionId, job: id },
	hostAddress: () => Server(),
	admission: obj({ people: arr(PersonId) }),
	state: { active: whileFollowed(bool()) },
	methods: {
		claim: method(obj({}), union([Prompt, nul()])),
		finish: method(obj({ text: union([Body, nul()]) })),
	},
});
