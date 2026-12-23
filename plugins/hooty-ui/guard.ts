// 运行命令或公开发布前要不要问一句：全局一个设置，和问命令的那张卡片（问发布的在 `publishing.ts`）。服务端、会话进程和网页都用这一份。
//
// - `CommandMode`：现在是哪一档。所有人和 AI 都能读，只有这台 Hooty 的主人能改。
// - `CommandApproval`：问“要运行这条命令吗”。AI 那一步停在那里等，答复会直接叫醒它。

import { bool, method, obj, oneOf, participant, Server, str } from "@earendil-works/pi-roam/v1";
import { RISKS } from "./guard-rules.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

/** 危险的才问（默认）、每条都问、不问。 */
export const MODES = ["risky", "all", "off"] as const;
export const Mode = oneOf(...MODES);
export type Mode = (typeof MODES)[number];
export const DEFAULT_MODE: Mode = "risky";

export const CommandMode = hooty.remote("command-mode", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	/** `editable`：看的人能不能改。 */
	state: { mode: Mode, editable: bool() },
	methods: { setMode: method(obj({ mode: Mode })) },
});

/** 一条命令最长多少字：再长就没法整条给人看，直接不让跑。 */
export const COMMAND_MAX = 20_000;

export const CommandApproval = hooty.request("command", {
	version: 1,
	input: obj({ command: str({ max: COMMAND_MAX }), risk: oneOf(...RISKS) }),
	answer: obj({ allow: bool() }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	// 停着的那一步自己会收到答复，不用再给会话发一条消息。
	notice: false,
	title: messages.message("askTitle"),
	describe: ({ command }) => command,
});
