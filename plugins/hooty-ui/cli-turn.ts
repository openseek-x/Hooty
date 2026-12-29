import {
	arr,
	bool,
	int,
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
	union,
} from "@earendil-works/pi-roam/v1";
import { hooty } from "./plugin.ts";

const states = ["queued", "running", "waiting_approval", "failed", "succeeded", "stopping", "stopped"] as const;
export const Status = oneOf("", "withdrawn", ...states);
export type Status = Static<typeof Status>;
const Turn = obj({
	state: oneOf(...states),
	entry: opt(int()),
	result: opt(str()),
	reason: opt(str()),
});
export type Turn = Static<typeof Turn>;
const key = { ticket: str() };
export const CliTurn = hooty.remote("cli-turn", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		submit: method(obj({ ...key, person: PersonId, name: str(), text: str() })),
		inspect: method(obj({ ...key, stop: bool() }), union([Turn, nul()])),
	},
});

// 工作进程只同步列表需要的状态和条目号，不复制对话正文或审批内容。
export const Snapshot = obj({ ticket: str(), entry: int(), status: Status });
export type Snapshot = Static<typeof Snapshot>;
export const CliReports = hooty.remote("cli-reports", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		save: method(obj({ items: arr(Snapshot, { max: 64 }) })),
		pending: method(obj({ after: str() }), arr(str(), { max: 64 })),
	},
});
