// 运行命令前要不要问。管两处：直接跑的命令，和往终端里敲的命令。

import { agentTool } from "@earendil-works/pi-roam/v1";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import { raiseAsAgents } from "@earendil-works/pi-roam/v1/worker";
import type { Step } from "./ask-first.ts";
import { COMMAND_MAX, CommandApproval, type Mode } from "./guard.ts";
import { commandRisk, type Risk } from "./guard-rules.ts";

const OPEN = agentTool(TerminalToolsKind.name, "open");
const SEND = agentTool(TerminalToolsKind.name, "send");

const WORDS: Step["words"] = {
	changed: "The command changed after a person was asked about it.",
	expired: "Nobody approved this command in time. It did not run.",
	closed: "The approval request was closed. The command did not run.",
	declined:
		"The person declined to run this command. It did not run. Don't run it another way: " +
		"tell them what you wanted to do and why, or continue without it.",
};

export function commandStep(name: string, args: Readonly<Record<string, unknown>>): Step | undefined {
	const command = commandOf(name, args);
	if (command === undefined) return undefined;
	return {
		what: command,
		words: WORDS,
		look: async (mode) => {
			const risk = riskIn(mode, command);
			if (risk === undefined) return undefined;
			if (command.length > COMMAND_MAX)
				return { block: `This command is too long to show a person whole (${command.length} characters).` };
			return { raise: (context) => raiseAsAgents(CommandApproval, { input: { command, risk }, why: "" }, context) };
		},
	};
}

/** 这次调用要跑的命令；不是跑命令的调用是 `undefined`。 */
function commandOf(name: string, args: Readonly<Record<string, unknown>>): string | undefined {
	if (name === "bash" || name === OPEN) return typeof args.command === "string" ? args.command : undefined;
	if (name !== SEND || !Array.isArray(args.keys)) return undefined;
	// 按键名混在文字里：空格键是空格，回车、`C-u` 这些当成断开，免得和后面的命令粘成一个词。
	return args.keys.map((key) => (key === "Space" ? " " : KEY.test(String(key)) ? "\n" : String(key))).join("");
}

/** tmux 的按键名。 */
const KEY = /^(?:[CMS]-.+|Enter|Escape|B?Tab|BSpace|Up|Down|Left|Right|Home|End|[NP]Page|Page(?:Up|Down)|[DI]C|F\d+)$/;

function riskIn(mode: Mode, command: string): Risk | undefined {
	if (mode === "off" || command.trim() === "") return undefined;
	return commandRisk(command) ?? (mode === "all" ? "any" : undefined);
}
