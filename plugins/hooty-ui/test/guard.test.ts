// 运行命令前那道关，在真实的服务和会话进程里走一遍（模型是测试用的，按脚本调用命令）。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	agentTool,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	type JsonObject,
	type JsonValue,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, ServerCommands, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type Choice, CommandMode, type Mode, SessionMode } from "../guard.ts";
import { SettingsStore } from "../server.ts";

const HOOTY = join(import.meta.dirname, "..");

let t: TestServer;
let folder: FolderPath;
let owner: PagePerson;
let home: WorkspaceId;

beforeEach(async () => {
	folder = ids.folder(await mkdtemp(join(tmpdir(), "hooty-guard-")));
	t = await testServer({ plugins: [HOOTY, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	home = await asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: owner.person } as const;
		const pi = await things.pi({}, ctx);
		const at = { workspace: pi, name: "Home", input: { folder }, by };
		return (await makeWorkspace(things, Project, at, ctx)).workspace;
	});
});

afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
});

const there = (name: string) => existsSync(join(folder, name));
const put = (name: string) => writeFile(join(folder, name), "x");

it("普通命令直接跑，不问", async () => {
	const session = await sessionCalling("bash", { command: "echo hello > a.txt" });
	await send(session);
	assert.ok(there("a.txt"));
	assert.equal(await inboxCount(), 0);
});

it("删文件先问：没答复不动，允许了才删", async () => {
	await put("a.txt");
	const session = await sessionCalling("bash", { command: "rm a.txt" });
	const done = send(session);
	const asked = await question();
	assert.deepEqual(asked.input, { command: "rm a.txt", risk: "delete" });
	assert.equal(asked.conversation?.session, session);
	assert.ok(there("a.txt"));
	await as(owner, async (ctx) =>
		(await ctx.get(Request, { request: asked.request })).answer!({ answer: { allow: true } }, ctx),
	);
	await done;
	assert.ok(!there("a.txt"));
	assert.equal(await inboxCount(), 0);
});

it("不允许就不跑，AI 知道是人没同意", async () => {
	await put("a.txt");
	const session = await sessionCalling("bash", { command: "rm a.txt" });
	const done = send(session);
	const { request } = await question();
	await as(owner, async (ctx) => (await ctx.get(Request, { request })).decline!({}, ctx));
	assert.match(lastToolResult(await done), /declined to run this command/);
	assert.ok(there("a.txt"));
});

it("等着答复时重启，答复之后接着跑", async () => {
	await put("a.txt");
	const session = await sessionCalling("bash", { command: "rm a.txt" });
	send(session).catch(() => {});
	const { request } = await question();
	t = await t.restart(context);
	await as(owner, async (ctx) => (await ctx.get(Request, { request })).answer!({ answer: { allow: true } }, ctx));
	await answerIn(session);
	assert.ok(!there("a.txt"));
});

it("在脚本里跑命令、往终端里敲命令，也都问", async () => {
	await put("a.txt");
	const open = agentTool(TerminalToolsKind.name, "open");
	const calls = [`tools.bash({ command: "rm a.txt" })`, `tools.${open}({ command: "rm -rf a" })`];
	for (const [index, call] of calls.entries()) {
		const session = await sessionCalling("codemode", { code: `return await ${call};` });
		const done = send(session);
		const { request, input } = await question();
		assert.deepEqual(input, { command: ["rm a.txt", "rm -rf a"][index], risk: "delete" });
		await as(owner, async (ctx) => (await ctx.get(Request, { request })).decline!({}, ctx));
		assert.match(lastToolResult(await done), /declined to run this command/);
	}
	assert.ok(there("a.txt"));
});

it("选了每条都问，普通命令也停下；选了不问，删文件也直接跑", async () => {
	await setMode("all");
	const careful = await sessionCalling("bash", { command: "echo hello > b.txt" });
	const done = send(careful);
	const { request, input } = await question();
	assert.equal((input as { risk: string }).risk, "any");
	assert.ok(!there("b.txt"));
	await as(owner, async (ctx) => (await ctx.get(Request, { request })).answer!({ answer: { allow: true } }, ctx));
	await done;
	assert.ok(there("b.txt"));

	await setMode("off");
	await send(await sessionCalling("bash", { command: "rm b.txt" }));
	assert.ok(!there("b.txt"));
	assert.equal(await inboxCount(), 0);
});

it("只有主人能改：别的人和会话里的 AI 都改不了", async () => {
	const session = await sessionCalling("bash", { command: "true" });
	const guest = await person(t, { name: "Guest", in: [home] }, context);
	for (const who of [guest, { kind: "worker", session }] as const) {
		await as(who, async (ctx) => {
			const ref = await ctx.get(CommandMode, {});
			assert.equal(await until(ref.mode, () => true, ctx), "risky");
			assert.equal(ref.editable.value, false);
			await assert.rejects(ref.setMode({ mode: "off" }, ctx), { code: "forbidden" });
		});
	}
	await as(owner, async (ctx) => {
		const ref = await ctx.get(CommandMode, {});
		assert.equal(await until(ref.editable, (can) => can, within("the owner's right", ctx)), true);
		assert.equal(ref.mode.value, "risky");
	});
});

async function setMode(mode: Mode): Promise<void> {
	await as(owner, async (ctx) => {
		const ref = await ctx.get(CommandMode, {});
		await ref.setMode({ mode }, ctx);
		await until(ref.mode, (now) => now === mode, within("the mode", ctx));
	});
}

/** 一个会话，它的模型先调用工具 `tool`，再回答 “Done.”。 */
async function sessionCalling(tool: string, args: JsonObject, next: string[] = []): Promise<SessionId> {
	const script = [callAnswer(tool, args), "Done.", ...next];
	const provider = await testModelProvider(t, { workspace: home, by: owner, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	return asServer(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const at = { workspace: home, name: "S", input: { model }, by };
		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, at, ctx)).workspace);
	});
}

async function send(session: SessionId): Promise<ConversationView> {
	await as(owner, async (ctx) => {
		const feed = withTicks(await mainOf(session, ctx), "send")!;
		await feed.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
	return answerIn(session);
}

function answerIn(session: SessionId): Promise<ConversationView> {
	return as(owner, async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		return (await until(read.view, (view) => answered(view as ConversationView | null), within("the answer", ctx)))!;
	}) as Promise<ConversationView>;
}

async function mainOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}

/** 收件箱里等主人答复的那一条；没有就等。 */
function question() {
	return as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		const watching = await inbox.revision.watch(ctx);
		try {
			for (;;) {
				const revision = inbox.revision.value;
				const [row] = (await inbox.actionablePage({ limit: 10 }, ctx)).rows;
				if (row !== undefined) return row;
				await until(inbox.revision, (now) => now !== revision, within("the request", ctx));
			}
		} finally {
			await watching.stop();
		}
	});
}

function inboxCount() {
	return as(owner, async (ctx) => (await ctx.get(RequestInbox, {})).count({}, ctx));
}

function answered(view: ConversationView | null): boolean {
	return (
		view?.entries.some((entry) => entry.kind === "pi.assistant" && textOf(entry, "assistant") === "Done.") ?? false
	);
}

function lastToolResult(view: ConversationView): string {
	const results = view.entries.filter((entry) => entry.kind === "pi.tool-result");
	return textOf(results.at(-1), "toolResult") ?? "";
}

function textOf(entry: EntryRecord | undefined, role: "assistant" | "toolResult"): string | undefined {
	const message = entry?.model?.[0];
	if (message?.role !== role || typeof message.content === "string") return undefined;
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context);
}

async function as<T>(who: PagePerson | PiRoamPrincipal, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(who as PiRoamPrincipal, context)).root(fn, context);
}

async function choose(session: SessionId, mode: Choice) {
	await as(owner, async (ctx) => {
		const ref = await ctx.get(SessionMode, { session });
		await ref.setMode({ mode }, ctx);
		await until(ref.choice, (value) => value === mode, within("session mode", ctx));
	});
}

function effective(session: SessionId) {
	return as(owner, async (ctx) => (await ctx.get(SessionMode, { session })).mode.value);
}

it("会话独立保存，跟随默认的会话才随全局值变化，重启后保持选择", async () => {
	const a = await sessionCalling("bash", { command: "echo first > a.txt" });
	const b = await sessionCalling("bash", { command: "echo second > b.txt" });
	assert.equal(await effective(a), "risky");
	await choose(a, "read-only");
	await setMode("off");
	assert.equal(await effective(a), "read-only");
	assert.equal(await effective(b), "off");
	t = await t.restart(context);
	assert.equal(await effective(a), "read-only");
	assert.match(lastToolResult(await send(a)), /Read-only/);
	assert.ok(!there("a.txt"));
	await send(b);
	assert.ok(there("b.txt"));
	await choose(a, "inherit");
	assert.equal(await effective(a), "off");
	await setMode("all");
	assert.equal(await effective(a), "all");
});

it("归档保留审批选择，永久删除只清掉该会话的选择，重启后仍成立", async () => {
	const a = await sessionCalling("bash", { command: "true" });
	const b = await sessionCalling("bash", { command: "true" });
	await setMode("all");
	await choose(a, "read-only");
	await choose(b, "off");
	const store = await thingsStore(t.host, context);
	await asServer(async (ctx) => {
		const ref = await ctx.get(SessionMode, { session: a });
		const settings = await ctx.get(SettingsStore, {});
		await store.setArchived({ parent: home, workspace: a, archived: true }, ctx);
		await settings.set({ session: a, value: "read-only" }, ctx);
		await store.setArchived({ parent: home, workspace: a, archived: false }, ctx);
		assert.equal(ref.choice.value, "read-only");
		await store.removeWorkspace({ workspace: a }, ctx);
		await until(ref.choice, (value) => value === "inherit", within("session setting removed", ctx));
		// 模拟删除前已通过鉴权，删除回调完成后才到达存储的写入。
		await settings.set({ session: a, value: "off" }, ctx);
	});
	t = await t.restart(context);
	await asServer(async (ctx) => {
		const ref = await ctx.get(SessionMode, { session: a });
		assert.equal(ref.choice.value, "inherit");
		assert.equal(ref.mode.value, "all");
	});
	assert.equal(await effective(b), "off");
});

it("只读允许读文件，阻止直接写入、编辑与嵌套脚本", async () => {
	await setMode("read-only");
	await put("keep.txt");
	const read = await sessionCalling("read", { path: "keep.txt" });
	assert.match(lastToolResult(await send(read)), /^x/);
	for (const session of [
		await sessionCalling("write", { path: "new.txt", content: "new" }),
		await sessionCalling("edit", { path: "keep.txt", edits: [{ oldText: "x", newText: "changed" }] }),
		await sessionCalling("codemode", { code: 'return await tools.bash({command:"rm keep.txt"})' }),
	])
		assert.match(lastToolResult(await send(session)), /Read-only/);
	assert.ok(!there("new.txt"));
	assert.ok(there("keep.txt"));
	assert.equal(await inboxCount(), 0);
});

it("每次询问覆盖写入和编辑，等待中改成只读后原批准不能执行", async () => {
	const write = await sessionCalling("write", { path: "new.txt", content: "x" });
	await choose(write, "all");
	const done = send(write);
	const first = await question();
	assert.equal((first.input as { tool: string }).tool, "write");
	assert.ok(!there("new.txt"));
	await as(owner, async (ctx) =>
		(await ctx.get(Request, { request: first.request })).answer!({ answer: { allow: true } }, ctx),
	);
	await done;
	assert.ok(there("new.txt"));
	const edit = await sessionCalling("edit", { path: "new.txt", edits: [{ oldText: "x", newText: "y" }] });
	await choose(edit, "all");
	const edited = send(edit);
	const second = await question();
	assert.equal((second.input as { tool: string }).tool, "edit");
	await choose(edit, "read-only");
	await as(owner, async (ctx) =>
		(await ctx.get(Request, { request: second.request })).answer!({ answer: { allow: true } }, ctx),
	);
	assert.match(lastToolResult(await edited), /Read-only/);
});

it("成员不能改会话模式，会话进程只能读取自己那一档", async () => {
	const session = await sessionCalling("bash", { command: "true" });
	const other = await sessionCalling("bash", { command: "true" });
	const guest = await person(t, { name: "Guest", in: [home] }, context);
	await choose(session, "read-only");
	await as({ kind: "worker", session }, async (ctx) => {
		const ref = await ctx.get(SessionMode, { session });
		assert.equal(ref.mode.value, "read-only");
		await assert.rejects(ref.setMode({ mode: "off" }, ctx), { code: "forbidden" });
		await assert.rejects(ctx.get(SessionMode, { session: other }));
	});
	await assert.rejects(
		as(guest, async (ctx) => (await ctx.get(SessionMode, { session })).setMode({ mode: "off" }, ctx)),
	);
	assert.equal(await effective(session), "read-only");
});

async function signedCommand() {
	const { token } = await (await t.host.get(SignIns, {}, context)).issue(
		{ person: owner.person, name: owner.name, kind: "device", provider: "test", subject: owner.person, label: "CLI" },
		context,
	);
	return async (op: string, args: Record<string, JsonValue>) => {
		const cli = (await t.host.registry(ServerCommands, context)).value.get("hooty-bot")!;
		return (await cli.run(context, { token, request: { op, ...args } })) as {
			ok: boolean;
			taskId: string;
			state: string;
			result: string;
			tasks: { taskId: string; state: string }[];
		};
	};
}

it("CLI 审批跨重启保留原任务，拒绝后不再执行该命令", async () => {
	const call = await signedCommand();
	const session = await sessionCalling("bash", { command: "rm checked.txt" });
	await put("checked.txt");
	const input = { session, text: "测试审批", requestId: "approval" };
	const job = await call("bot run", input);
	assert.ok(job.taskId, JSON.stringify(job));
	const { request } = await question();
	const status = () => call("task status", { task: job.taskId });
	assert.equal((await status()).state, "waiting_approval");
	t = await t.restart(context);
	assert.deepEqual(await call("bot run", input), job);
	assert.equal((await status()).state, "waiting_approval");
	await as(owner, async (ctx) => (await ctx.get(Request, { request })).decline!({}, ctx));
	assert.match(lastToolResult(await answerIn(session)), /declined/);
	assert.equal(there("checked.txt"), true);
	assert.equal((await status()).result, "Done.");
});

it("CLI 只停止指定输入，不打断同一会话等待审批的上一项", async () => {
	const call = await signedCommand();
	const session = await sessionCalling("bash", { command: "rm keep.txt" });
	await put("keep.txt");
	const job = await call("bot run", { session, text: "等待批准", requestId: "a" });
	const { request } = await question();
	const queued = await call("bot run", { session, text: "待排队", requestId: "b" });
	const stop = { task: queued.taskId, requestId: "stop-b" };
	const second = await call("task stop", stop);
	assert.equal(second.state, "stopped", JSON.stringify(second));
	assert.deepEqual(await call("task stop", stop), second);
	assert.equal((await call("task status", { task: job.taskId })).state, "waiting_approval");
	await as(owner, async (ctx) => (await ctx.get(Request, { request })).decline!({}, ctx));
	await answerIn(session);
	assert.ok(there("keep.txt"));
	assert.equal((await call("task status", { task: queued.taskId })).state, "stopped");
});

it("CLI 停止待审批的任务后撤回对应审批且不再执行", async () => {
	const call = await signedCommand();
	const session = await sessionCalling("bash", { command: "rm untouched.txt" });
	await put("untouched.txt");
	const { taskId: task } = await call("bot run", { session, text: "等待", requestId: "wait" });
	await question();
	const result = await call("task stop", { task, requestId: "stop" });
	assert.ok(["stopping", "stopped"].includes(result.state), JSON.stringify(result));
	await as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		const watching = await inbox.revision.watch(ctx);
		try {
			for (;;) {
				const rev = inbox.revision.value;
				if ((await inbox.actionablePage({ limit: 10 }, ctx)).rows.length === 0) break;
				await until(inbox.revision, (r) => r !== rev, within("关闭审批", ctx));
			}
		} finally {
			await watching.stop();
		}
	});
	assert.equal((await call("task status", { task })).state, "stopped");
	assert.ok(there("untouched.txt"));
});

it("CLI 连续排队后停止第三项，第二项的审批和执行保持独立", async () => {
	const call = await signedCommand();
	const args = { command: "echo check" };
	const session = await sessionCalling("bash", args, [callAnswer("bash", args), "Second.", "Third."]);
	await choose(session, "all");
	const start = (requestId: string) => call("bot run", { session, text: requestId, requestId });
	const one = await start("one");
	const first = await question();
	const two = await start("two"),
		three = await start("three");
	assert.ok(one.taskId && two.taskId && three.taskId && two.taskId !== three.taskId);
	const status = (job: typeof one) => call("task status", { task: job.taskId });
	assert.equal((await status(three)).state, "queued");
	t = await t.restart(context);
	await as(owner, async (ctx) => (await ctx.get(Request, { request: first.request })).decline!({}, ctx));
	await answerIn(session);
	const second = await question();
	assert.notEqual(first.request, second.request);
	assert.equal((await status(two)).state, "waiting_approval");
	await call("task stop", { task: three.taskId, requestId: "stop-3" });
	assert.equal((await status(two)).state, "waiting_approval");
	assert.equal((await status(three)).state, "stopped");
	assert.equal((await question()).request, second.request);
	await as(owner, async (ctx) => {
		const chat = withTicks(await mainOf(session, ctx), "read")!;
		await (await ctx.get(Request, { request: second.request })).decline!({}, ctx);
		await until(
			chat.view,
			(v) => (v as ConversationView | null)?.entries.some((e) => textOf(e, "assistant") === "Second.") ?? false,
			within("第二项答复", ctx),
		);
	});
	assert.equal((await status(two)).result, "Second.");
});

it("CLI 停止当前审批后继续下一项，列表和详情同步", async () => {
	const call = await signedCommand();
	const session = await sessionCalling("bash", { command: "echo check" });
	await choose(session, "all");
	const first = await call("bot run", { session, text: "首条", requestId: "first" });
	await question();
	const next = await call("bot run", { session, text: "后续", requestId: "later" });
	const listing = async () => (await call("task list", { session })).tasks;
	assert.equal((await listing()).find((r) => r.taskId === first.taskId)?.state, "waiting_approval");
	const stop = await call("task stop", { task: first.taskId, requestId: "stop" });
	assert.ok(["stopped", "stopping"].includes(stop.state));
	await answerIn(session);
	assert.equal((await call("task status", { task: next.taskId })).result, "Done.");
	assert.equal((await call("task status", { task: first.taskId })).state, "stopped");
	assert.equal((await listing()).find((r) => r.taskId === next.taskId)?.state, "succeeded");
});
