// Bot 资料属于个人，群内只保存当时选中的公开资料。会话和主聊天都按稳定标识关联。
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
import { ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import { hooty } from "./plugin.ts";

export type BotId = Brand<string, "hooty.ui.bot">;
export const BotId = str<BotId>();
// 内置身份与新建时的 UUID 使用不同取值，改名不会改变归属。
export const MAIN = "hooty" as BotId;
export const approaches = ["explore", "organize", "ask"] as const;
export const faces = ["mint", "honey", "sky", "coral", "stone"] as const;
export const shapes = ["bean", "flower", "square", "cloud"] as const;
export const moods = ["smile", "wink", "focus", "happy"] as const;
const profile = {
	name: str({ min: 1, max: 60 }),
	role: str({ max: 200 }),
	approach: oneOf(...approaches),
	color: oneOf(...faces),
	shape: oneOf(...shapes),
	mood: oneOf(...moods),
};
export const PublicProfile = obj(profile);
const personalFields = {
	...profile,
	instructions: str({ max: 4000 }),
	opening: str({ max: 500 }),
	model: ModelChoiceOrNull,
};
export const StoredProfile = obj(personalFields);
export const Profile = obj({ ...personalFields, memory: opt(str({ max: 4000 })) });
export type Profile = Static<typeof Profile>;
export const Bot = obj({ bot: BotId, revision: int(), profile: Profile });
export type Bot = Static<typeof Bot>;
export const PublicBot = obj({ bot: BotId, ...profile });
export type PublicBot = Static<typeof PublicBot>;

/** 显式选取可共享字段，新增的个人设置默认留在本人的资料里。 */
export function visibleBot({ bot, profile: { name, role, approach, color, shape, mood } }: Bot): PublicBot {
	return { bot, name, role, approach, color, shape, mood };
}

export const blank: Profile = {
	name: "",
	role: "",
	instructions: "",
	opening: "",
	approach: "explore",
	color: "mint",
	shape: "bean",
	mood: "smile",
	model: null,
};
export const mainBot: Bot = {
	bot: MAIN,
	revision: 0,
	profile: { ...blank, name: "Hooty", role: "日常对话与跟进", approach: "ask" },
};
export const ideas: Profile = {
	...blank,
	name: "火花",
	role: "从不同角度想点子",
	color: "honey",
	shape: "flower",
	mood: "wink",
	opening: "最近有什么想试试的事？哪怕只有半个想法也可以。",
	instructions: "从一个模糊的想法出发，给出两个差异明显的方向。每个方向附一个今天就能做的小实验，先不评判可行性。",
};
export const plan: Profile = {
	...blank,
	name: "小步",
	role: "把目标拆成行动",
	approach: "organize",
	color: "sky",
	shape: "square",
	mood: "focus",
	opening: "把手头的事告诉我，我们先找出第一步。",
	instructions: "先确认目标和时间，再按先后顺序整理成行动清单。区分已知条件和待确认的信息，不替我承诺日期。",
};
export const coach: Profile = {
	...blank,
	name: "问号",
	role: "用提问厘清思路",
	approach: "ask",
	color: "coral",
	shape: "cloud",
	mood: "happy",
	opening: "有什么事让你拿不定主意？",
	instructions: "先复述我在犹豫的地方。每次只问一个具体问题，帮我发现遗漏的条件。",
};
// 两个初始角色在第一次编辑时才写个人行。
export const starters: Bot[] = [
	{ bot: "ideas" as BotId, revision: 0, profile: { ...ideas, name: "灵感搭子" } },
	{ bot: "plan" as BotId, revision: 0, profile: { ...plan, name: "理一理" } },
];

export function catalog(saved: readonly Bot[]): Bot[] {
	const byId = new Map(saved.map((item) => [item.bot, item]));
	return [
		mainBot,
		...starters.map((item) => byId.get(item.bot) ?? item),
		...saved.filter((item) => !starters.some((base) => base.bot === item.bot)),
	];
}
export const folded = (name: string) => name.trim().toLowerCase();
export function nameProblem(name: string, bots: readonly Bot[], editing?: BotId) {
	const key = folded(name);
	if (!key) return "botEmpty" as const;
	if (bots.some((item) => item.bot !== editing && folded(item.profile.name) === key)) return "botDuplicate" as const;
	return undefined;
}

export const SaveBot = obj({ bot: opt(BotId), revision: int({ min: 0 }), profile: Profile });
export const StartChat = obj({ bot: BotId, kind: oneOf("home", "topic"), model: ModelChoiceOrNull });
// 控制单轮派工提示的体积。群成员来自一次批量查询，不逐个请求个人资料。
export const BOT_LIMIT = 32;
export const RoomInput = obj({
	name: str({ min: 1, max: 100 }),
	bots: arr(BotId, { max: BOT_LIMIT }),
	people: opt(arr(PersonId, { max: 32 })),
	from: opt(SessionId),
	excerpt: opt(str({ min: 1, max: 100000 })),
	model: ModelChoiceOrNull,
});
const Opened = obj({ session: SessionId });
export const Bots = hooty.remote("bots", {
	version: 4,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: { profiles: listOf(Bot), personal: bool() },
	methods: { save: method(SaveBot, Bot), start: method(StartChat, Opened), createRoom: method(RoomInput, Opened) },
});

export const Chat = obj({ selected: BotId, group: bool(), members: arr(PublicBot) });
export type Chat = Static<typeof Chat>;
export const SessionBot = hooty.remote("session-bot", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, thing: ThingId }),
	state: {
		discussion: whileFollowed(oneOf("none", "joined", "outside")),
		chat: whileFollowed(Chat),
		editable: whileFollowed(bool()),
		shared: whileFollowed(bool()),
	},
	methods: { choose: method(obj({ bot: BotId })) },
});

/** 只供原会话的 worker 按请求读取，页面不能从这里取得别人的个人指令。 */
export const Participant = obj({ person: PersonId, name: str() });
export type Participant = Static<typeof Participant>;
export const Brief = obj({
	bound: opt(bool()),
	chat: Chat,
	profile: union([Profile, nul()]),
	shared: opt(arr(Participant)),
});
export type Brief = Static<typeof Brief>;
export const SessionBrief = hooty.remote("session-brief", {
	version: 4,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		read: method(obj({ ticket: opt(str()), person: opt(PersonId), selected: opt(BotId) }), Brief),
		canSend: method(obj({ person: PersonId }), bool()),
	},
});
