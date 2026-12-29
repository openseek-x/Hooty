// 本地套接字也是输入边界。每种操作单独列出允许的字段，不接收调用人、作者或管理员标志。
import { arr, checkValue, lit, obj, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { PAPER_LIMIT } from "./bot-work.ts";
import { blank, Profile } from "./bots.ts";

const id = str({ min: 1, max: 200, pattern: "^[^\\s\\x00-\\x1f]+$" });
const text = str({ min: 1, max: PAPER_LIMIT });
const write = { requestId: id };
const room = { room: id, mention: opt(arr(id, { min: 1, max: 100 })) };
const run = { op: lit("bot run"), ...write, text, bot: opt(id) };
const command = union([
	obj({ op: lit("bot logout") }),
	obj({ op: lit("bot list"), room: opt(id) }),
	obj({ ...run, new: lit(true) }),
	obj({ ...run, session: id }),
	obj({ ...run, ...room }),
	obj({ op: lit("bot create"), ...write, text }),
	obj({ op: lit("room list"), room: opt(id) }),
	obj({ op: lit("room send"), ...write, ...room, text }),
	obj({ op: lit("task list"), room: opt(id), session: opt(id) }),
	obj({ op: lit("task status"), task: id }),
	obj({ op: lit("task stop"), ...write, task: id }),
]);
export type Command = Static<typeof command>;
const Envelope = obj({ token: str({ min: 1, max: 2048 }), request: command });

const messages = {
	invalid_argument: "命令参数或正文无效，请检查目标和输入。",
	unauthenticated: "需要有效的设备登录。请用 hooty bot login --stdin 登录。",
	forbidden: "没有当前目标的操作权，或目标已不可用。",
	request_conflict: "该请求标识已用于其他内容或目标。",
	invalid_bot: "指定的 Bot 在当前目标不可用。",
	invalid_member: "点名的成员在本群不可用。",
	duplicate_bot: "个人 Bot 名称已存在。",
	outcome_unknown: "会话创建结果待核实，请检查会话列表，勿换请求标识重试。",
	unavailable: "暂时无法完成操作，请检查实例和插件状态。",
};
export class Failure extends Error {
	readonly code: keyof typeof messages;
	constructor(code: keyof typeof messages) {
		super(messages[code]);
		this.code = code;
	}
}
export function fail(code: keyof typeof messages): never {
	throw new Failure(code);
}
export function parseCommand(value: unknown) {
	if (checkValue(Envelope, value) !== undefined) fail("invalid_argument");
	const data = value as Static<typeof Envelope>;
	const r = data.request;
	if (("text" in r && !r.text.trim()) || (r.op === "task list" && r.room && r.session)) fail("invalid_argument");
	if ("mention" in r && r.mention && new Set(r.mention).size !== r.mention.length) fail("invalid_member");
	return data;
}
export function parseProfile(text: string): Profile {
	let input: unknown;
	try {
		input = JSON.parse(text);
	} catch {
		return fail("invalid_argument");
	}
	if (!input || typeof input !== "object" || Array.isArray(input)) fail("invalid_argument");
	const profile = { ...blank, ...input };
	if (checkValue(Profile, profile) !== undefined || !profile.name.trim()) fail("invalid_argument");
	return profile;
}
