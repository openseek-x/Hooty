// 运行命令或公开发布前要不要问一句：全局一个设置，和问命令的那张卡片（问发布的在 `publishing.ts`）。服务端、会话进程和网页都用这一份。
//
// - `CommandMode`：现在是哪一档。所有人和 AI 都能读，只有这台 Hooty 的主人能改。
// - `CommandApproval`：问“要运行这条命令吗”。AI 那一步停在那里等，答复会直接叫醒它。

import { bool, method, obj, oneOf, participant, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { RISKS } from "./guard-rules.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

/** 两档：`risky` 按规则逐个确认危险命令，`off` 完全访问。沿用旧的存储值，只有会话可以选“跟随默认”。 */
export const MODES = ["risky", "off"] as const;
export const Mode = oneOf(...MODES);
export type Mode = (typeof MODES)[number];
export const DEFAULT_MODE: Mode = "risky";
export const CHOICES = ["inherit", ...MODES] as const;
export type Choice = (typeof CHOICES)[number];
const Choice = oneOf(...CHOICES);

export const CommandMode = hooty.remote("command-mode", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	/** `editable`：看的人能不能改。 */
	state: { mode: Mode, editable: bool() },
	methods: { setMode: method(obj({ mode: Mode })) },
});

export const SessionMode = hooty.remote("session-mode", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { mode: Mode, choice: Choice, defaultMode: Mode, editable: bool() },
	methods: { setMode: method(obj({ mode: Choice })) },
});

/** 一条命令最长多少字：再长就没法整条给人看，直接不让跑。 */
export const COMMAND_MAX = 20_000;

const CommandInput = obj({ command: str({ max: COMMAND_MAX }), risk: oneOf(...RISKS) });
const CommandAnswer = obj({ allow: bool() });

export const CommandApproval = hooty.request("command", {
	version: 2,
	input: CommandInput,
	answer: CommandAnswer,
	// 0.0.3 和 0.0.4 都写入 v1，后者多了 review。保留原值，由请求框架按当前结构重新校验。
	migrate: {
		input: (old) => old as Static<typeof CommandInput>,
		answer: (old) => old as Static<typeof CommandAnswer>,
	},
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	// 停着的那一步自己会收到答复，不用再给会话发一条消息。
	notice: false,
	title: messages.message("askTitle"),
	describe: ({ command }) => command,
});

export const ToolApproval = hooty.request("tool", {
	version: 1,
	input: obj({ tool: str(), args: str({ max: COMMAND_MAX }) }),
	answer: obj({ allow: bool() }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("askTitle"),
	describe: ({ tool }) => tool,
});
