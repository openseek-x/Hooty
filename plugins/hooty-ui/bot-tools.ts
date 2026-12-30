// 群回复和明确交办共用模型循环。每次实际调用都进入原有 ToolTask，复用工具开关、审批和中断规则。
import {
	arr,
	type Context,
	checkValue,
	num,
	obj,
	oneOf,
	opt,
	type SessionId,
	type Static,
	str,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	chord,
	type Context as ModelContext,
	NestedCallDoc,
	recordUsage,
	type TaskId,
	type TaskRuntime,
	type ToolCall,
	ToolTask,
	type ToolTaskResult,
} from "@earendil-works/pi-roam/v1/worker";
import type { CodeModeTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { BotAccess, type Origin } from "./bot-access.ts";
import { botMessages, botModelOptions } from "./bot-model.ts";
import { checkBot, explain, groupTool, parentKey, toolContext } from "./bot-policy.ts";
import { stepKey, calls as targets } from "./bot-resources.ts";
import { RunDispatch } from "./dispatch.ts";
import { Body } from "./room.ts";

type Engine<I> = TaskRuntime<I, { phase: "run" }, null, object>;
const paper = {
	name: "hooty__room__append",
	description: "Append text to the shared group draft only when explicitly asked. This is visible to the whole group.",
	parameters: obj({ text: Body }),
};
type Outcome =
	| { text: string; status: "done" | "rejected" }
	| { status: "unknown" }
	| { status: "exited"; code: number };

// 群模型可能只接受 apply_patch。只描述已开启的操作，每个调用仍由原来的单文件工具执行。
const replace = obj({ content: str() });
const modify = obj({ edits: arr(obj({ oldText: str({ min: 1 }), newText: str() }), { min: 1 }) });
export function filePatch(tools: readonly { name: string }[]) {
	const write = tools.some((tool) => tool.name === "write");
	const edit = tools.some((tool) => tool.name === "edit");
	if (!write && !edit) return;
	return {
		name: "apply_patch",
		description: [
			"Apply a structured change to one project file. Supply path and one change.",
			write && "change.content calls write once to create or replace the file.",
			edit && "change.edits calls edit once to replace unique, non-overlapping oldText matches with newText.",
		]
			.filter(Boolean)
			.join(" "),
		parameters: obj({
			path: str({ min: 1 }),
			// 用互斥结构，避免模型为两个可选字段同时填入正文和占位编辑。
			change: write && edit ? union([replace, modify]) : write ? replace : modify,
		}),
	};
}

function fileCall(call: ToolCall, patch: ReturnType<typeof filePatch>) {
	if (call.name !== "apply_patch") return call;
	if (!patch || checkValue(patch.parameters, call.arguments)) return;
	const { path, change } = call.arguments as Static<typeof patch.parameters>;
	return { ...call, name: "content" in change ? "write" : "edit", arguments: { path, ...change } };
}

// 只约束本人要求照原文执行的单个代码块，不从引用、历史或派工材料提取可执行内容。
export function verbatimBash(question: string) {
	const [before, block, after, extra] = question.split("```", 4);
	if (after === undefined || extra !== undefined || !block) return;
	if (!/原[样樣]|原封不[动動]|\b(?:verbatim|exactly as (?:written|shown))\b/iu.test(`${before}\n${after}`)) return;
	return /^(?:bash|sh|shell)[ \t]*\r?\n([\s\S]+?)\r?\n[ \t]*$/iu.exec(block)?.[1];
}

async function invoke<I>(
	api: Engine<I>,
	key: string,
	parentCallId: string,
	call: ToolCall,
	signal: AbortSignal,
	context: Context,
): Promise<Outcome> {
	const parent = api.taskId;
	let task: TaskId<ToolTaskResult> | undefined;
	await api.commit(async (tx) => {
		const slot = await tx.doc(NestedCallDoc, parent, key, null);
		if (slot.taskId) {
			// 该索引仅存放 ToolTask 子任务。
			task = slot.taskId as TaskId<ToolTaskResult>;
			return;
		}
		task = await tx.createTask(
			ToolTask,
			{
				kind: "nested",
				parent,
				parentCallId,
				key,
				progress: false,
				call: { ...call, id: `${parentCallId}/${key}` },
			},
			{ ownership: { kind: "task", taskId: parent } },
		);
		slot.kind = "nested";
		slot.taskId = task;
	}, context);
	let stopping: Promise<void> | undefined;
	const stop = () => {
		stopping = api.abortOwned(task!, context);
	};
	if (signal.aborted) stop();
	else signal.addEventListener("abort", stop, { once: true });
	try {
		await api.waitForTask(task!, context);
	} finally {
		signal.removeEventListener("abort", stop);
		await stopping;
	}
	const result = (await api.snapshot(NestedCallDoc, parent, key, context))?.result;
	if (!result || result.isError) {
		// 进程已退出不代表整条复合命令都未生效。只回传退出码，不公开终端输出和本地路径。
		const value = result?.structuredOutput;
		if (
			call.name === "bash" &&
			result?.diagnostics?.some((d) => d.code === "exit_code") &&
			value &&
			typeof value === "object" &&
			"exitCode" in value &&
			typeof value.exitCode === "number"
		)
			return { status: "exited", code: value.exitCode };
		const known = result?.diagnostics?.some((d) =>
			["blocked", "tool_unavailable", "invalid_arguments", "not_authorized"].includes(d.code ?? ""),
		);
		return known
			? {
					text: "Not executed. This operation is unavailable or not authorized for this request. Do not retry with a different tool.",
					status: "rejected",
				}
			: { status: "unknown" };
	}
	const value = result.structuredOutput;
	return { text: typeof value === "string" ? value : JSON.stringify(value ?? null), status: "done" };
}

export async function groupAnswer<I>(
	session: SessionId,
	origin: Exclude<Origin, { kind: "chat" }>,
	api: Engine<I>,
	input: ModelContext,
	signal: AbortSignal,
	context: Context,
) {
	const agent = await api.agent(context);
	const ref = agent.model;
	const model = ref && api.models.getModel(ref.provider, ref.modelId);
	if (!model) return "";
	const step = stepKey(origin);
	const parent = `hooty-${step}`;
	await api.memo(parentKey(parent), origin, context);
	// MCP 的工具名和说明来自具体连接。回传范围不允许使用该账号时，不把连接资料交给群模型。
	const candidates = agent.callable.filter(groupTool);
	const available = [];
	const connections = new Map<string, boolean>();
	for (const candidate of candidates) {
		if (candidate.name.startsWith("mcp__")) {
			// 安装后的工具保留了连接标识，模型不能自行指定。
			const { thing } = candidate as Pick<CodeModeTool, "thing">;
			if (!thing) continue;
			if (!connections.has(thing))
				connections.set(
					thing,
					(await chord((ctx) => checkBot(ctx, session, origin, [{ kind: "connection", thing }]), context)).allowed,
				);
			if (!connections.get(thing)) continue;
		}
		available.push(candidate);
	}
	const releases = new Map<NonNullable<CodeModeTool["openRun"]>, () => Promise<void>>();
	const messages = [...input.messages];
	const question = messages.at(-1)?.content;
	const text = typeof question === "string" ? question : "";
	const exact = origin.kind === "room" ? verbatimBash(text) : undefined;
	const tools = available.map(({ name, description, parameters }) => ({
		name,
		description,
		parameters: exact && name === "bash" ? obj({ command: oneOf(exact), timeout: opt(num()) }) : parameters,
	}));
	const patch = filePatch(available);
	const systemPrompt = [
		input.systemPrompt,
		"Use the tools provided for this request. For known project files use read directly. No shell setup or tool discovery is needed.",
		patch &&
			"The host's apply_patch function routes each change to exactly one of the listed file tools. A request to use only write can be fulfilled through apply_patch with change.content when write is available. Do not look for a shell executable.",
		exact
			? "If asked to run the supplied shell block verbatim, pass it unchanged in a single bash call, including any verification in that block. Do not split the command or substitute other tools."
			: "When composing your own shell commands, keep changes separate from verification.",
		"Never retry an operation after a refusal or an uncertain result.",
	]
		.filter(Boolean)
		.join("\n");
	const offered = patch ? [...tools, patch, paper] : [...tools, paper];
	const allowed = async () => {
		const used = (await api.snapshot(targets, api.taskId, step, context))?.operations ?? [];
		return !signal.aborted && (await chord((ctx) => checkBot(ctx, session, origin, used), context)).allowed;
	};
	const t = botMessages(text);
	let rejected = false;
	let writes = 0;
	const report = (text: string, interrupted = false) =>
		[
			text,
			writes && (interrupted || rejected) ? t("roomFileWrites", writes) : "",
			rejected ? t("roomNotExecuted") : "",
		]
			.filter(Boolean)
			.join("\n");
	// 只在明确的群请求中提供共创稿操作，普通会话的工具表不变。
	try {
		for (let round = 0; round < 8; round++) {
			if (!(await allowed())) return "";
			const reply = await api.models.completeSimple(
				model,
				{ ...input, systemPrompt, messages, tools: offered },
				botModelOptions(agent, signal),
			);
			await api.commit(async (tx) => {
				await recordUsage(tx, api.conversationId, "models", `${reply.provider}/${reply.model}`, reply.usage);
			}, context);
			if (!(await allowed())) return "";
			const calls = reply.content.filter((c) => c.type === "toolCall");
			if (!calls.length)
				return reply.stopReason === "stop"
					? report(
							reply.content
								.flatMap((c) => (c.type === "text" ? [c.text] : []))
								.join("\n")
								.trim(),
						)
					: "";
			if (reply.stopReason !== "toolUse" && reply.stopReason !== "stop") return "";
			messages.push(reply);
			for (const [index, call] of calls.entries()) {
				if (!(await allowed())) return "";
				if (exact && call.name === "bash" && call.arguments.command !== exact)
					return report(t("roomCommandChanged"), true);
				const key = `${step}/${round}/${index}`;
				let result: Outcome;
				if (call.name === paper.name && !checkValue(paper.parameters, call.arguments)) {
					// 参数已用共创稿的正文上限校验，请求号由宿主生成。
					const text = call.arguments.text as string;
					if (origin.kind === "dispatch") {
						const marked = await chord(
							async (ctx) =>
								(await ctx.get(RunDispatch, { session, id: origin.job })).update(
									{
										runner: String(api.taskId),
										attempt: origin.attempt,
										event: { kind: "effect", index: origin.step },
									},
									ctx,
								),
							context,
						);
						if (!marked?.steps[Math.max(0, origin.step)]?.pendingEffect) return "";
					}
					const request = await api.memo(`paper/${key}`, uuidv7(), context);
					const decision = await chord(
						async (ctx) =>
							(await ctx.get(BotAccess, { session })).append({ origin, note: { text, request } }, ctx),
						context,
					);
					result = decision.allowed
						? { text: "Appended.", status: "done" }
						: { text: explain(decision), status: "rejected" };
				} else {
					const mapped = fileCall(call, patch);
					if (!mapped) return origin.kind === "room" ? report(t("roomInvalidPatch"), true) : "";
					const selected = available.find((t) => t.name === mapped.name);
					// installedTool 保留 CodeModeTool 的生命周期扩展，Durable 的基础工具类型未声明它。
					const begin = (selected as Pick<CodeModeTool, "openRun"> | undefined)?.openRun;
					if (begin && !releases.has(begin)) {
						const kind = call.name.startsWith("hooty__browser__") ? "browser" : "owner";
						const access = await chord((ctx) => checkBot(ctx, session, origin, [{ kind }]), context);
						if (access.allowed) {
							const close = await begin(api.conversationId, toolContext(access, origin, context));
							if (close) releases.set(begin, close);
						}
					}
					result =
						selected && (!begin || releases.has(begin))
							? await invoke(api, key, parent, mapped, signal, context)
							: { text: "Not executed. The tool or the requested account is unavailable.", status: "rejected" };
					if (result.status === "done" && (mapped.name === "write" || mapped.name === "edit")) writes++;
				}
				// 交办步骤的空结果表示未完成，依赖它的步骤不能拿状态提示冒充成果。
				if (origin.kind === "dispatch" && result.status !== "done") return "";
				if (result.status === "exited" || result.status === "unknown") {
					if (!(await allowed())) return "";
					return report(
						result.status === "exited" ? t("roomCommandExit", result.code) : t("roomCheckResult"),
						true,
					);
				}
				if (result.status === "rejected") rejected = true;
				messages.push({
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text: result.text }],
					isError: result.status !== "done",
					timestamp: api.now(),
				});
			}
		}
		return origin.kind === "room" && (await allowed()) ? report(t("roomToolLimit"), true) : "";
	} finally {
		await Promise.all([...releases.values()].map((close) => close()));
	}
}
