// 会话进程里的那道关：AI 要做的事，先看是不是要问人；要问就停在那一步等答复。
// 装在每个会话、每个 AI（子 AI 也算）身上。读不到设置时只允许受控读取。
// 写法照上游的例子 `docs/recipes/rc-approvals/worker.ts`。要问哪些事在 `ask-command.ts` 和 `ask-publish.ts`。

import {
	type Context,
	type JsonValue,
	type RequestId,
	reportError,
	type SessionId,
	SessionRequestWrites,
} from "@earendil-works/pi-roam/v1";
import {
	chord,
	hook,
	RequestSettled,
	type RequestSettledValue,
	raiseAsAgents,
	ToolTask,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import { COMMAND_MAX, type Mode, SessionMode, ToolApproval } from "./guard.ts";
import { hooty } from "./plugin.ts";

type Args = Readonly<Record<string, unknown>>;

/** 可能要问的一步。 */
export type Step = {
	/** 要做的事，写成一段文字：等答复的时候变了，之前的答复就不算数。 */
	readonly what: string;
	/** 按 `mode` 现在要不要问：不用问是 `undefined`；`block` 是没法问，也不能做；`raise` 去问。 */
	look(
		mode: Mode,
		context: Context,
	): Promise<undefined | { readonly block: string } | { raise(context: Context): ReturnType<typeof raiseAsAgents> }>;
	/** 没做成时告诉 AI 的话。 */
	readonly words: Readonly<Record<"changed" | "expired" | "closed" | "declined", string>>;
};

/** 这一步问过什么：哪个请求，人看到的是什么。 */
export type Asked = { readonly request: RequestId; readonly command: string };
export const ASKED = hooty.id("asked");

/** `steps` 逐个看这次调用归不归自己管。 */
export function askFirst(session: SessionId, steps: readonly ((name: string, args: Args) => Step | undefined)[]) {
	return hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			// read 是内置的文件读取工具。只读模式不猜测脚本、插件或终端是否有副作用。
			if (call.name === "read") return undefined;
			const mode = await modeNow(session, context);
			let step: Step | undefined;
			for (const each of steps) step ??= each(call.name, call.arguments);
			const asked = await api.memo<Asked>(ASKED, context);
			if (mode === "unavailable") {
				if (asked) await withdraw(session, asked.request, context);
				return { block: "Read-only fallback allows only the read tool. Do not run commands or make changes." };
			}
			// codemode 内部实际调用的每个工具都会再进一次这里。旧“每次询问”留下的待审批仍要能结束。
			if (!step && call.name !== "codemode" && asked) step = toolStep(call.name, call.arguments);
			if (step === undefined) return undefined;
			const { what, words } = step;
			if (asked !== undefined && asked.command !== what) return { block: words.changed };
			const settled = asked === undefined ? undefined : await api.readSignal(RequestSettled, asked.request, context);
			if (settled?.kind === "value" && !approved(settled.value))
				return { block: refusal(words, settled.value.status) };
			const question = await step.look(mode, context);
			if (question === undefined) {
				// 等的时候设置改松了：不用再问，把问题撤回。
				if (asked !== undefined) await withdraw(session, asked.request, context);
				return undefined;
			}
			if ("block" in question) return question;
			if (settled?.kind === "value") return undefined;
			const gated = { conversationId: api.conversationId, callId: call.id, taskId: api.taskId };
			let receipt: Awaited<ReturnType<typeof raiseAsAgents>>;
			try {
				// 同一步再问一次，得到的还是同一个请求。
				receipt = await question.raise(withRequestInvocation(gated, context));
			} catch (error) {
				// 插件正在更新，请求类型还没回来：接着等已经问过的那个。
				if (asked === undefined) throw error;
				return { sleep: { signals: [RequestSettled.key(asked.request)] } };
			}
			if (asked === undefined) await api.memo<Asked>(ASKED, { request: receipt.request, command: what }, context);
			// 已经关掉、不会再有人答复的（比如会话归档了）：不让做，也不一直等。
			if (receipt.status !== "open" && receipt.status !== "resolved")
				return { block: refusal(words, receipt.status) };
			return { sleep: { signals: [RequestSettled.key(receipt.request)] } };
		},
	});
}

function toolStep(tool: string, input: Args): Step {
	const args = JSON.stringify(input, null, 2);
	return {
		what: JSON.stringify([tool, args]),
		words: {
			changed: "The tool call changed after it was shown for approval.",
			expired: "The tool approval expired. Nothing ran.",
			closed: "The tool approval was closed. Nothing ran.",
			declined: "The person declined this tool call. Do not retry it another way.",
		},
		look: async () => {
			if (args.length > COMMAND_MAX) return { block: "The tool arguments are too long to review. Split the work." };
			return { raise: (ctx) => raiseAsAgents(ToolApproval, { input: { tool, args }, why: "" }, ctx) };
		},
	};
}

/** 读不到设置时返回 `unavailable`：只允许读取文件，不按任何一档放行。 */
async function modeNow(session: SessionId, context: Context): Promise<Mode | "unavailable"> {
	try {
		return await chord(async (ctx) => (await ctx.get(SessionMode, { session })).mode.value, context);
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		reportError("hooty: approval mode unavailable, restricting tool calls to reads", error, context);
		return "unavailable";
	}
}

function approved({ status, result }: RequestSettledValue): boolean {
	return status === "resolved" && isAllow(result);
}

function isAllow(result: JsonValue | undefined): boolean {
	return typeof result === "object" && result !== null && "allow" in result && result.allow === true;
}

function refusal(words: Step["words"], status: RequestSettledValue["status"]): string {
	return status === "expired" || status === "closed" ? words[status] : words.declined;
}

/** 撤回一个不用再问的请求；撤不掉也只是问题还留在那里。 */
async function withdraw(session: SessionId, request: RequestId, context: Context): Promise<void> {
	try {
		await chord(async (ctx) => {
			await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
		}, context);
	} catch {
		// 已经按设置放行，问题留着没有影响。
	}
}
