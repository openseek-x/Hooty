// 身份保存在受信任的输入或任务上。模型只能提供工具参数，不能指定授权人和结果受众。
import {
	arr,
	bool,
	int,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	ThingId,
	TypedPath,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { BotId } from "./bots.ts";
import { hooty } from "./plugin.ts";
import { Note } from "./room.ts";

export const Operation = union([
	obj({ kind: oneOf("turn", "owner", "browser", "spawn", "paper") }),
	obj({
		kind: oneOf("thing"),
		thing: ThingId,
		workspace: opt(WorkspaceId),
		tick: oneOf("read", "write", "edit", "share"),
	}),
	obj({ kind: oneOf("workspace"), workspace: WorkspaceId, tick: oneOf("read", "make", "share") }),
	obj({
		kind: oneOf("machine"),
		machine: MachineId,
		action: oneOf("read", "write", "execute"),
		path: opt(TypedPath),
		folder: opt(TypedPath),
	}),
	obj({ kind: oneOf("connection"), thing: ThingId }),
]);
export type Operation = Static<typeof Operation>;
const ChatOrigin = obj({
	kind: oneOf("chat"),
	person: PersonId,
	bot: BotId,
	audience: oneOf("personal", "shared", "group"),
	ticket: opt(str()),
	resources: opt(arr(Operation)),
});
export const Origin = union([
	ChatOrigin,
	obj({ kind: oneOf("room"), job: str() }),
	obj({ kind: oneOf("dispatch"), job: str(), attempt: int({ min: 1 }), step: int({ min: -1 }) }),
]);
export type Origin = Static<typeof Origin>;

export const Decision = obj({
	allowed: bool(),
	path: opt(str()),
	project: opt(obj({ root: str(), machine: MachineId })),
	actor: opt(PersonId),
	managed: opt(bool()),
	reason: opt(oneOf("sender", "audience", "account", "resource")),
});
export type Decision = Static<typeof Decision>;

export const BotAccess = hooty.remote("bot-access", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		append: method(obj({ origin: Origin, note: Note }), Decision),
		check: method(obj({ origin: Origin, operations: arr(Operation) }), Decision),
	},
});
