// 把文件发布成链接：服务端、会话进程和网页共用的约定。
//
// - `Publishing`：会话进程请本机服务端去问云端。登录令牌只在服务端，会话进程拿到的是只能传这一次的票据。
// - `PublishApproval`：问“可以发布吗”。和运行命令前那张卡片一样，AI 停在那一步等答复。

import {
	arr,
	bool,
	checkValue,
	int,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	participant,
	type Schema,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

/** AI 看到的工具名。 */
export const LINKS = "hooty__links";
export const PUBLISH = `${LINKS}__publish`;
export const LIST = `${LINKS}__list`;

/** 只有自己、某个团队的人、拿到链接的人。 */
export const WHO = ["me", "team", "anyone"] as const;
export const Who = oneOf(...WHO);
export type Who = (typeof WHO)[number];

/** 默认留几天、最多留几天、标题最长多少字，和云端一样，改了要两边一起改。 */
export const DAYS = 90;
export const DAYS_MAX = 365;
export const TITLE_MAX = 100;
export const PATH_MAX = 4096;

/** 想要的样子。没写的：新发布用默认的，更新就保持原样。 */
export const Wish = obj({
	title: opt(str({ max: TITLE_MAX })),
	who: opt(Who),
	/** 团队的名字或编号。 */
	team: opt(str({ max: TITLE_MAX })),
	days: opt(int({ min: 1, max: DAYS_MAX })),
});

/** 一个已经发布的链接。 */
const PUBLISHED = {
	id: str(),
	url: str(),
	title: str(),
	who: Who,
	team: opt(str()),
	/** 秒。 */
	published_at: int(),
	expires_at: int(),
	version: int(),
	files: int(),
	bytes: int(),
	/** 被下架了，谁都打不开。 */
	blocked: bool(),
};
export const Published = obj(PUBLISHED);
export type Published = Static<typeof Published>;

/** 一张上传票据，和云端收什么。 */
const TICKET = {
	ticket: str(),
	url: str(),
	types: arr(str()),
	max_file: int(),
	max_bytes: int(),
	max_files: int(),
	max_path: int(),
};
export const Ticket = obj(TICKET);
export type Ticket = Static<typeof Ticket>;

/** 已经发布的，新的在前；和账号站上管理它们的网页。 */
export const Links = obj({ items: arr(Published), manage: str() });

export const Publishing = hooty.remote("publishing", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	/** 登录了，而且这个会话的 AI 用得了云端工具。 */
	state: { on: bool() },
	methods: {
		/** 要一张上传票据。`update` 是要更新的链接。 */
		ticket: method(obj({ update: opt(str()), wish: Wish }), Ticket),
		/** 不传文件，只改标题、谁能看、留几天。 */
		change: method(obj({ update: str(), wish: Wish }), Published),
		list: method(undefined, Links),
		/** 这台 Hooty 的主人：用的是他的账号，能不能公开由他答复。 */
		owner: method(undefined, PersonId),
	},
});

/** 云端的回答里要用的几项，查过对不对。它以后多给几项，这里照样能用。 */
export const publishedIn = (answer: unknown): Published => only(Published, PUBLISHED, answer);
export const ticketIn = (answer: unknown): Ticket => only(Ticket, TICKET, answer);

/** 云端说不行时的说明。写给人看的中文，原样给 AI，它会转告用户。 */
export function refusalIn(answer: unknown, status: number): string {
	const words = fieldsOf(answer).error_description;
	return typeof words === "string" && words !== "" ? words : `Hooty Cloud answered ${status}.`;
}

export function fieldsOf(answer: unknown): Readonly<Record<string, unknown>> {
	return typeof answer === "object" && answer !== null ? (answer as Readonly<Record<string, unknown>>) : {};
}

function only<T>(schema: Schema<T>, names: object, answer: unknown): T {
	const from = fieldsOf(answer);
	const kept = Object.fromEntries(
		Object.keys(names).flatMap((name) => (from[name] === undefined ? [] : [[name, from[name]]])),
	);
	const wrong = checkValue(schema, kept);
	if (wrong !== undefined) throw new Error(`Hooty Cloud's answer isn't understood: ${wrong}`);
	return kept as T;
}

/** 账号站上管理这些链接的网页，给主人看；没登录或者不是主人就是空的。 */
export const PublishedPage = hooty.remote("published-page", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { url: str() },
	methods: {},
});

/** 从链接里认出编号；直接给编号也行。是不是自己的由云端判断。 */
export function idIn(link: string): string {
	return link
		.trim()
		.replace(/^.*\/p\//s, "")
		.replace(/[/?#].*$/s, "");
}

/** 只问主人（`ask-publish.ts` 指定收件人）：一起用这个会话的人看得到，但点不了。 */
export const PublishApproval = hooty.request("publish", {
	version: 1,
	input: obj({
		/** 空的就是只改设置，不传文件。 */
		path: str({ max: PATH_MAX }),
		title: str({ max: TITLE_MAX }),
		who: Who,
		team: str({ max: TITLE_MAX }),
		/** 0 是没说：新发布用默认的，更新就不变。 */
		days: int({ min: 0, max: DAYS_MAX }),
		/** 更新哪个链接；空的就是新发布。 */
		update: str({ max: PATH_MAX }),
	}),
	answer: obj({ allow: bool() }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("askTitle"),
	describe: ({ title, path }) => title || path,
});
