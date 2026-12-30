// 每轮的身份随输入落盘。工具从自己的任务或父调用读取，审批恢复时再次核对，禁止按会话缓存发言人。
import {
	agentTool,
	type Context,
	type Ctx,
	checkValue,
	forbidden,
	obj,
	type PiRoamPrincipal,
	resolvedPath,
	type SessionId,
	ThingId,
	TypedPath,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	conversationKey,
	inputAuthor,
	inputScope,
	type Location,
	type PlacedMention,
	TOOL_SCOPE,
} from "@earendil-works/pi-roam/v1/harness";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { PartyMention, ThingSubject, WorkspaceMention, WorkspaceSubject } from "@earendil-works/pi-roam/v1/mentions";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import {
	chord,
	type HookApi,
	hook,
	LiveDoc,
	ToolTask,
	type WorkerRuntime,
	withToolActor,
} from "@earendil-works/pi-roam/v1/worker";
import type { ExecutionPolicy, OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { BotAccess, type Decision, type Operation, Origin } from "./bot-access.ts";
import { parentTask, recordTarget, stepKey, touched } from "./bot-resources.ts";
import { projectShell } from "./bot-shell.ts";
import type { forTurn } from "./bot-worker.ts";
import { MAIN, SessionBrief } from "./bots.ts";
import { prefix } from "./cli-worker.ts";
import { RunDispatch, SPAWN } from "./dispatch.ts";
import type { dispatchTurn } from "./dispatch-worker.ts";
import { LIST, PUBLISH } from "./publishing.ts";
import { Results } from "./room.ts";
import { sharedBots } from "./shared-work.ts";

type Sources = Parameters<typeof dispatchTurn>[1];
const denied = () => forbidden("hooty: this Bot request no longer has a verified sender and audience");
const file = obj({ machine: MachineId, path: TypedPath });
const openTerminal = agentTool(TerminalToolsKind.name, "open");
const readDoc = agentTool(DocumentKind.name, "read");
const changeDoc = [agentTool(DocumentKind.name, "edit"), agentTool(DocumentKind.name, "write")];
const makeDoc = agentTool(DocumentKind.name, "make");

function resources(mentions: readonly PlacedMention[]): Operation[] {
	const result: Operation[] = [];
	for (const { type, subject } of mentions) {
		if (type === PartyMention.name) continue;
		if (type === "pi.files.file" && !checkValue(file, subject)) {
			// 文件来源已按上传和拖入共同使用的机器与路径结构校验。
			const { machine, path } = subject as { machine: MachineId; path: string };
			result.push({ kind: "machine", action: "read", machine, path });
		} else if (type === WorkspaceMention.name && !checkValue(WorkspaceSubject, subject)) {
			// 上方已按 WorkspaceSubject 校验。
			result.push({ kind: "workspace", workspace: (subject as WorkspaceSubject).workspace, tick: "read" });
		} else if (!checkValue(ThingSubject, subject)) {
			// 上方已按 ThingSubject 校验。
			const { workspace, thing } = subject as ThingSubject;
			result.push({ kind: "thing", thing, workspace, tick: "read" });
		} else result.push({ kind: "owner" });
	}
	return result;
}

export function readOrigin(raw: unknown): Origin | undefined {
	if (raw === undefined) return;
	if (checkValue(Origin, raw)) throw denied();
	// 只有通过 Origin 结构校验的持久化记录可以参与授权。
	return raw as Origin;
}

export async function turnOrigin(open: OpenHarness | undefined, api: HookApi, context: Context) {
	const run = (await api.snapshot(LiveDoc, api.conversationId, context))?.run;
	if (!run) return;
	if (!run.inputs.length) {
		const entry = run.first && (await api.entry(run.first, context));
		return entry ? readOrigin(inputScope(entry)) : undefined;
	}
	const inputs = run.inputs;
	if (!open) throw denied();
	return open.durable.commit(async (tx) => {
		let origin: Origin | undefined;
		let plain = false;
		for (const id of inputs) {
			const record = await tx.submission(id);
			if (record?.type !== "input" || record.entry === undefined) continue;
			const entry = await tx.entry(record.entry);
			if (!entry) throw denied();
			const value = readOrigin(inputScope(entry));
			const author = inputAuthor(entry);
			if (
				record.requestId?.startsWith(prefix) &&
				(value?.kind !== "chat" || value.ticket !== record.requestId.slice(prefix.length))
			)
				throw denied();
			if (!value) plain = true;
			else {
				if (author?.kind === "person" && (value.kind !== "chat" || author.person !== value.person)) throw denied();
				if (
					origin &&
					(origin.kind !== "chat" ||
						value.kind !== "chat" ||
						origin.person !== value.person ||
						origin.bot !== value.bot ||
						origin.ticket !== value.ticket ||
						origin.audience !== value.audience)
				)
					throw denied();
				origin =
					origin?.kind === "chat" && value.kind === "chat"
						? { ...value, resources: [...(origin.resources ?? []), ...(value.resources ?? [])] }
						: value;
			}
		}
		if (plain && origin) throw denied();
		return origin;
	}, context);
}

export async function checkBot(
	ctx: Ctx<PiRoamPrincipal>,
	session: SessionId,
	origin: Origin,
	operations: Operation[] = [],
): Promise<Decision> {
	if (
		origin.kind === "room" &&
		!(await until((await ctx.get(Results, { session, job: origin.job })).active, () => true, ctx))
	)
		throw denied();
	if (
		origin.kind === "dispatch" &&
		!(await until((await ctx.get(RunDispatch, { session, id: origin.job })).active, () => true, ctx))
	)
		throw denied();
	return (await ctx.get(BotAccess, { session })).check({ origin, operations }, ctx);
}

export function toolContext(result: Decision, origin: Origin, ctx: Context) {
	return result.actor
		? withToolActor(
				{
					person: result.actor,
					managed: result.managed,
					project: result.project,
					request: origin.kind === "chat" ? "chat" : stepKey(origin),
				},
				ctx,
			)
		: ctx;
}

export function explain(result: Decision) {
	switch (result.reason) {
		case "audience":
			return "Not executed. This source is not shared with everyone receiving the answer. Use a private conversation or share it first.";
		case "account":
			return "Not executed. This account or connection is not authorized for this request and audience.";
		case "resource":
			return "Not executed. The sender or the agent lacks access to this operation. Continue only with independent permitted work.";
		default:
			return "Not executed. The original request is no longer authorized.";
	}
}

export async function verifyTurn(session: SessionId, origin: Origin, api: HookApi, context: Context) {
	const resources = await touched(api, context);
	return chord(async (ctx) => {
		if (!(await checkBot(ctx, session, origin, resources)).allowed) throw denied();
	}, context);
}

// 交办任务可同时调用多个 Bot，父任务按受信任的调用号分别记住来源。
export const parentKey = (callId: string) => `${TOOL_SCOPE}/${callId}`;
export function botGate(session: SessionId, sources: Sources) {
	return hook(ToolTask, {
		async beforeTool(call, api, context) {
			const open = sources.harness.value;
			let origin = readOrigin(await api.memo(TOOL_SCOPE, context));
			const parent = call.parent;
			if (!origin && parent) {
				if (!open) throw denied();
				const memos = await open.durable.commit(async (tx) => (await tx.task(parent.taskId))?.memos, context);
				const direct = memos?.[parentKey(parent.callId)];
				origin = readOrigin(direct ?? memos?.[TOOL_SCOPE]);
				if (direct) await api.memo(parentTask, parent.taskId, context);
				if (!origin && parent.callId.startsWith("hooty-")) throw denied();
			}
			if (!origin) origin = await turnOrigin(open, api, context);
			if (!origin) return;
			await api.memo(TOOL_SCOPE, origin, context);
			await verifyTurn(session, origin, api, context);
			if (call.name === "codemode") return;
			if (!open) throw denied();
			const agent = await api.agent(context);
			const tool = (parent ? agent.callable : agent.tools).find((t) => t.name === call.name);
			if (!tool) throw denied();
			const at = await open.location(conversationKey(api.conversationId), context);
			const op = action(session, tool, call.arguments, at);
			const check = await chord((ctx) => checkBot(ctx, session, origin, [op]), context);
			if (!check.allowed) return { block: explain(check) };
		},
	});
}

export function groupTool(tool: { name: string }) {
	const { name } = tool;
	return (
		["read", "edit", "write", "bash", openTerminal, makeDoc, readDoc, LIST, PUBLISH, ...changeDoc].includes(name) ||
		name.startsWith("hooty__browser__tools__") ||
		name.startsWith("mcp__") ||
		name.startsWith("hooty__computer__tools__") ||
		name.startsWith("pi__terminals__tools__")
	);
}

function action(
	session: SessionId,
	tool: Parameters<ExecutionPolicy["execute"]>[0],
	args: Record<string, unknown>,
	at: Location | undefined,
): Operation {
	const { name } = tool;
	if (name === readDoc || changeDoc.includes(name)) {
		if (checkValue(ThingId, args.document)) throw denied();
		// 工具传入的对象号通过 ThingId 校验。
		return { kind: "thing", thing: args.document as ThingId, tick: name === readDoc ? "read" : "write" };
	}
	if (name === makeDoc) {
		if (args.workspace !== undefined && checkValue(WorkspaceId, args.workspace)) throw denied();
		// 不指定工作区时，makeAsAgents 使用当前会话。
		return { kind: "workspace", workspace: (args.workspace as WorkspaceId | undefined) ?? session, tick: "make" };
	}
	const terminal = name.startsWith("pi__terminals__tools__");
	if (terminal || ["read", "edit", "write", "bash"].includes(name)) {
		if (!at) throw denied();
		if (name === "bash" || terminal)
			return { kind: "machine", machine: at.machine, folder: at.folder, action: "execute" };
		const path = typeof args.path === "string" && resolvedPath(at.folder, args.path);
		if (!path) throw denied();
		return {
			kind: "machine",
			machine: at.machine,
			folder: at.folder,
			path,
			action: name === "read" ? "read" : "write",
		};
	}
	if (name === SPAWN) return { kind: "spawn" };
	if (name.startsWith("mcp__") && tool.thing) return { kind: "connection", thing: tool.thing };
	if (name.startsWith("hooty__browser__")) return { kind: "browser" };
	return { kind: "owner" };
}

export function botPolicy(runtime: WorkerRuntime, sources: Sources, select: typeof forTurn): ExecutionPolicy {
	const { session } = runtime;
	return {
		async input({ conversation, author, text, requestId, subjects }, context) {
			const settings = sources.settings.value;
			if (author.kind !== "person" || !settings?.known || settings.main !== conversation) return;
			return runtime.host.root(async (ctx) => {
				const person = author.person;
				const ticket = requestId.startsWith(prefix) ? requestId.slice(prefix.length) : undefined;
				if (ticket === "") throw denied();
				const brief = await (await ctx.get(SessionBrief, { session })).read(
					{ person, ...(ticket ? { ticket } : {}) },
					ctx,
				);
				const base = brief.shared ? { ...brief.chat, members: sharedBots } : brief.chat;
				const chat = ticket ? brief.chat : select(base, [{ role: "user", content: text, timestamp: 0 }]);
				if (!ticket && !brief.bound && !chat.group && chat.selected === MAIN && chat === base) return;
				const origin: Origin = {
					kind: "chat",
					person,
					bot: chat.selected,
					audience: brief.shared ? "shared" : chat.group ? "group" : "personal",
					...(ticket ? { ticket } : {}),
					...(subjects.length ? { resources: resources(subjects) } : {}),
				};
				if (!(await checkBot(ctx, session, origin)).allowed) throw denied();
				return origin;
			}, context);
		},
		async execute(tool, args, api, at, context) {
			const origin = readOrigin(await api.memo(TOOL_SCOPE, context));
			if (!origin) return tool.execute(args, api, context);
			// Durable 已按工具声明校验参数。资源标识仍在进入授权接口前按具体操作核对。
			const params = args as Record<string, unknown>;
			const op = action(session, tool, params, at);
			const ops = [op];
			if (tool.name === PUBLISH && params.path !== undefined) {
				if (!at) throw denied();
				ops.push({ kind: "machine", machine: at.machine, action: "execute" });
			}
			const check = () => chord((ctx) => checkBot(ctx, session, origin, ops), context);
			const before = await check();
			if (!before.allowed)
				return {
					isError: true,
					output: [{ type: "text", text: explain(before) }],
					diagnostics: [{ severity: "error", code: "not_authorized", message: explain(before) }],
				};
			if (
				op.kind !== "spawn" &&
				!(op.kind === "machine" && op.action === "read") &&
				!(op.kind === "thing" && op.tick === "read") &&
				tool.name !== LIST
			) {
				// 同一 Durable 调用在进程退出后可能重新进入 execute。未知结果绝不能再次写入。
				const issued = "hooty.ui.effect-issued";
				if (await api.memo<boolean>(issued, context))
					throw forbidden("hooty: verify the previous operation before submitting again");
				if (origin.kind === "dispatch") {
					const runner = await api.memo<number>(parentTask, context);
					if (!runner) throw denied();
					await chord(async (ctx) => {
						const target = await ctx.get(RunDispatch, { session, id: origin.job });
						const reserved = await target.update(
							{ runner: String(runner), attempt: origin.attempt, event: { kind: "effect", index: origin.step } },
							ctx,
						);
						if (!reserved?.steps[Math.max(0, origin.step)]?.pendingEffect) throw denied();
					}, context);
				}
				await api.memo(issued, true, context);
			}
			await recordTarget(api, origin, op, context);
			const executor = before.project && tool.name === "bash" ? projectShell(api, before.project.root) : api;
			const result = await tool.execute(
				before.path ? { ...params, path: before.path } : args,
				executor,
				toolContext(before, origin, context),
			);
			if (!(await check()).allowed)
				throw forbidden("hooty: authorization changed, verify the outcome before retrying");
			return result;
		},
	};
}
