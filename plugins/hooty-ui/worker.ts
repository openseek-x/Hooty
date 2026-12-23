// 会话进程里的那道关：AI 每次要跑命令，先看是不是要问；要问就停在那一步等人答复。
// 装在每个会话、每个 AI（子 AI 也算）身上，不靠设置里放没放东西。读不到设置时按默认的那一档。
// 管两处：直接跑的命令，和往终端里敲的命令。写法照上游的例子 `docs/recipes/rc-approvals/worker.ts`。

import {
	agentTool,
	type Context,
	contribute,
	defineFacet,
	type JsonValue,
	type RequestId,
	reportError,
	type SessionId,
	SessionRequestWrites,
} from "@earendil-works/pi-roam/v1";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import {
	chord,
	defineExtension,
	hook,
	RequestSettled,
	type RequestSettledValue,
	raiseAsAgents,
	ToolTask,
	WorkerRuntime,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { COMMAND_MAX, CommandApproval, CommandMode, DEFAULT_MODE, type Mode } from "./guard.ts";
import { commandRisk, type Risk } from "./guard-rules.ts";
import { hooty } from "./plugin.ts";

const OPEN = agentTool(TerminalToolsKind.name, "open");
const SEND = agentTool(TerminalToolsKind.name, "send");

/** 这一步问过什么：哪个请求，人看到的是哪条命令。 */
type Asked = { readonly request: RequestId; readonly command: string };
const ASKED = hooty.id("asked");

export default defineFacet((host) => {
	contribute(host, hooty.id("guard"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		self.contribute(HarnessPlugins, [defineExtension({ name: hooty.id("guard"), hooks: [gate(session)] })]);
	});
});

function gate(session: SessionId) {
	return hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			const command = commandOf(call.name, call.arguments);
			if (command === undefined) return undefined;
			const asked = await api.memo<Asked>(ASKED, context);
			if (asked !== undefined && asked.command !== command)
				return { block: "The command changed after a person was asked about it." };
			const risk = riskIn(await modeNow(context), command);
			if (risk === undefined) {
				// 等的时候设置改松了：不用再问，把问题撤回。
				if (asked !== undefined) await withdraw(session, asked.request, context);
				return undefined;
			}
			if (command.length > COMMAND_MAX)
				return { block: `This command is too long to show a person whole (${command.length} characters).` };
			const settled = asked === undefined ? undefined : await api.readSignal(RequestSettled, asked.request, context);
			if (settled?.kind === "value") return approved(settled.value) ? undefined : { block: refusal(settled.value) };
			const gated = { conversationId: api.conversationId, callId: call.id, taskId: api.taskId };
			let receipt: Awaited<ReturnType<typeof raiseAsAgents>>;
			try {
				// 同一步再问一次，得到的还是同一个请求。
				receipt = await raiseAsAgents(
					CommandApproval,
					{ input: { command, risk }, why: "" },
					withRequestInvocation(gated, context),
				);
			} catch (error) {
				// 插件正在更新，请求类型还没回来：接着等已经问过的那个。
				if (asked === undefined) throw error;
				return { sleep: { signals: [RequestSettled.key(asked.request)] } };
			}
			if (asked === undefined) await api.memo<Asked>(ASKED, { request: receipt.request, command }, context);
			// 已经关掉、不会再有人答复的（比如会话归档了）：不让跑，也不一直等。
			if (receipt.status !== "open" && receipt.status !== "resolved")
				return { block: refusal({ status: receipt.status }) };
			return { sleep: { signals: [RequestSettled.key(receipt.request)] } };
		},
	});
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

async function modeNow(context: Context): Promise<Mode> {
	try {
		return await chord(async (ctx) => (await ctx.get(CommandMode, {})).mode.value, context);
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		reportError("hooty: the command mode can't be read; the default is used", error, context);
		return DEFAULT_MODE;
	}
}

function approved({ status, result }: RequestSettledValue): boolean {
	return status === "resolved" && isAllow(result);
}

function isAllow(result: JsonValue | undefined): boolean {
	return typeof result === "object" && result !== null && "allow" in result && result.allow === true;
}

/** 命令没跑成时告诉 AI 的话。 */
function refusal({ status }: Pick<RequestSettledValue, "status">): string {
	if (status === "expired") return "Nobody approved this command in time. It did not run.";
	if (status === "closed") return "The approval request was closed. The command did not run.";
	return (
		"The person declined to run this command. It did not run. Don't run it another way: " +
		"tell them what you wanted to do and why, or continue without it."
	);
}

/** 撤回一个不用再问的请求；撤不掉也只是问题还留在那里。 */
async function withdraw(session: SessionId, request: RequestId, context: Context): Promise<void> {
	try {
		await chord(async (ctx) => {
			await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
		}, context);
	} catch {
		// 命令已经按设置放行，问题留着没有影响。
	}
}
