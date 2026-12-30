// 运行命令前那道关，在真实的服务和会话进程里走一遍（模型是测试用的，按脚本调用命令）。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { makeThing, makeWorkspace, ServerCommands, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import {
	callAnswer,
	callsAnswer,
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
import { Bots, MAIN, SessionBot, starters } from "../bots.ts";
import { type Choice, CommandMode, type Mode, SessionMode } from "../guard.ts";
import { Discussion } from "../room.ts";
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

it("明确选择个人 Bot 后文件和命令均在获权的项目机器执行", async () => {
	for (const [tool, args, name] of [
		["bash", { command: "echo hello > bot-shell.txt" }, "bot-shell.txt"],
		["write", { path: "bot-file.txt", content: "hello" }, "bot-file.txt"],
	] as const) {
		const session = await sessionCalling(tool, args);
		await as(owner, async (ctx) => (await ctx.get(SessionBot, { session })).choose({ bot: starters[0]!.bot }, ctx));
		const view = await send(session);
		assert.ok(there(name), lastToolResult(view));
	}
});

it("同一群 Bot 通过文件、Bash 和子进程写入同一文件，降权后符号链接也不能写入", async () => {
	const guest = await person(t, { name: "小周", in: [] }, context);
	const pi = (await thingsStore(t.host, context)).pi;
	const project = ids.folder(await mkdtemp(join(folder, "project-")));
	const file = join(project, "target.txt");
	const alias = join(project, "alias.txt");
	const outside = join(folder, "private.txt");
	const escaped = join(project, "external");
	await writeFile(outside, "private");
	await symlink(outside, escaped);
	await symlink(file, alias);
	const provider = await testModelProvider(
		t,
		{
			workspace: pi,
			by: owner,
			script: [
				callsAnswer([
					{ tool: "write", args: { path: file, content: "file" } },
					{
						tool: "bash",
						args: {
							command: `sh -c 'if cat ../private.txt || cat external || echo error >> external || test -n "$HOOTY_INSTANCE_PURPOSE"; then exit 1; fi; printf confined > new.txt'`,
						},
					},
					{ tool: "bash", args: { command: `printf shell >> "${file}"` } },
					{ tool: "bash", args: { command: `sh -c 'printf child >> "$1"' sh "${alias}"` } },
					{ tool: "write", args: { path: escaped, content: "leaked" } },
				]),
				"答复",
			],
		},
		context,
	);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	await as(owner, async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(
			{ name: "项目", bots: [MAIN], model, people: [guest.person] },
			ctx,
		);
		await useFolder(ctx, group.session, project);
		const share = withTicks(await ctx.get(Workspace, { workspace: group.session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		for (const [index, role] of (["editor", "participant"] as const).entries()) {
			await writeFile(file, "unchanged");
			await share.setRole({ party, role }, ctx);
			await as(guest, async (c) => {
				const room = await c.get(Discussion, group);
				await room.send({ request: uuidv7(), text: "@Hooty 写文件并运行命令", privately: false }, c);
				const next = await until(
					room.thread,
					(q) =>
						q.rows.length === 2 * (index + 1) &&
						q.rows[0]?.kind === "reply" &&
						["done", "failed"].includes(q.rows[0].state),
					within("tool result", c),
				);
				assert.equal(
					await readFile(file, "utf8"),
					index === 0 ? "fileshellchild" : "unchanged",
					next.rows[0]!.text,
				);
				assert.equal(await readFile(outside, "utf8"), "private");
				assert.equal(await readFile(join(project, "new.txt"), "utf8"), "confined");
				assert.match(next.rows[0]!.text, /未执行/u);
			});
		}
	});
});

it("群 Bot 不执行模型追加参数后的命令", async () => {
	const provider = await testModelProvider(
		t,
		{
			workspace: (await thingsStore(t.host, context)).pi,
			by: owner,
			script: [callAnswer("bash", { command: "printf extra > changed.txt" }), "答复"],
		},
		context,
	);
	await as(owner, async (ctx) => {
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const group = await (await ctx.get(Bots, {})).createRoom({ name: "命令", bots: [MAIN], model }, ctx);
		await useFolder(ctx, group.session);
		const room = await ctx.get(Discussion, group);
		await room.send(
			{ request: uuidv7(), text: "@Hooty 请原样运行\n```bash\nprintf extra\n```", privately: false },
			ctx,
		);
		const thread = await until(
			room.thread,
			(q) => q.rows[0]?.kind === "reply" && ["done", "failed"].includes(q.rows[0].state),
			within("命令不一致", ctx),
		);
		assert.match(thread.rows[0]!.text, /与原文不一致/u);
		assert.ok(!there("changed.txt"));
	});
});

it("群 Bot 的项目搜索、结构化补丁和命令回执沿用原发起人权限", async () => {
	const guest = await person(t, { name: "小周", in: [] }, context);
	const project = ids.folder(await mkdtemp(join(folder, "project-")));
	const target = join(project, "结果.txt");
	await writeFile(join(project, "订单号.txt"), "123");
	await writeFile(join(folder, "private.txt"), "private");
	const provider = await testModelProvider(
		t,
		{
			workspace: (await thingsStore(t.host, context)).pi,
			by: owner,
			script: [
				callsAnswer([
					{ tool: "apply_patch", args: { path: "结果.txt", change: { content: "123" } } },
					{
						tool: "apply_patch",
						args: { path: "结果.txt", change: { edits: [{ oldText: "123", newText: "123-OK" }] } },
					},
					{
						tool: "bash",
						args: {
							command:
								"if rg -q private ../private.txt; then exit 1; fi; rg --files -g '订单号.txt' -g '结果.txt' > files.txt && rg -n 123 订单号.txt > matches.txt",
						},
					},
					{ tool: "bash", args: { command: "printf once >> once.txt && cat once.txt ." } },
					{ tool: "write", args: { path: "late.txt", content: "late" } },
				]),
				"答复",
			],
		},
		context,
	);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	await as(owner, async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(
			{ name: "搜索", bots: [MAIN], model, people: [guest.person] },
			ctx,
		);
		await useFolder(ctx, group.session, project);
		const share = withTicks(await ctx.get(Workspace, { workspace: group.session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		for (const [index, role] of (["editor", "participant"] as const).entries()) {
			await share.setRole({ party, role }, ctx);
			await writeFile(target, "unchanged");
			const text = await as(guest, async (c) => {
				const room = await c.get(Discussion, group);
				await room.send({ request: uuidv7(), text: "@Hooty 处理订单号", privately: false }, c);
				const result = await until(
					room.thread,
					(q) =>
						q.rows.length === 2 * (index + 1) &&
						q.rows[0]?.kind === "reply" &&
						["done", "failed"].includes(q.rows[0].state),
					within("群命令回执", c),
				);
				return result.rows[0]!.text;
			});
			assert.equal(await readFile(target, "utf8"), index ? "unchanged" : "123-OK", text);
			if (!index) {
				assert.match(text, /退出码 1/u);
				assert.match(text, /文件写入.*2/u);
				assert.match(text, /请勿重复提交/u);
				assert.doesNotMatch(text, /once/u);
			} else assert.match(text, /未执行/u);
			assert.equal(await readFile(join(project, "once.txt"), "utf8"), "once");
			assert.ok(!existsSync(join(project, "late.txt")));
			assert.deepEqual((await readFile(join(project, "files.txt"), "utf8")).trim().split("\n").sort(), [
				"结果.txt",
				"订单号.txt",
			]);
			assert.equal((await readFile(join(project, "matches.txt"), "utf8")).trim(), "1:123");
		}
	});
});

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

it("逐个确认放行普通命令；完全访问时删文件也直接跑", async () => {
	await setMode("risky");
	await send(await sessionCalling("bash", { command: "echo hello > b.txt" }));
	assert.ok(there("b.txt"));
	assert.equal(await inboxCount(), 0);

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

function answerIn(session: SessionId, expected = "Done."): Promise<ConversationView> {
	return as(owner, async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		return (await until(
			read.view,
			(view) => answered(view as ConversationView | null, expected),
			within("the answer", ctx),
		))!;
	}) as Promise<ConversationView>;
}

async function mainAgent(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	return agent;
}

async function useFolder(ctx: Ctx<PiRoamPrincipal>, session: SessionId, project = folder) {
	const agent = await mainAgent(session, ctx);
	const at = (await until(agent.location, (value) => !!value, within("session location", ctx)))!;
	await withTicks(agent, "configure")!.moveLocation({ location: { machine: at.machine, folder: project } }, ctx);
}

async function mainOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const agent = await mainAgent(session, ctx);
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

function answered(view: ConversationView | null, expected: string): boolean {
	return (
		view?.entries.some((entry) => entry.kind === "pi.assistant" && textOf(entry, "assistant") === expected) ?? false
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
	await choose(a, "off");
	await setMode("risky");
	assert.equal(await effective(a), "off");
	assert.equal(await effective(b), "risky");
	t = await t.restart(context);
	assert.equal(await effective(a), "off");
	await send(a);
	await send(b);
	assert.ok(there("a.txt"));
	assert.ok(there("b.txt"));
	await choose(a, "inherit");
	assert.equal(await effective(a), "risky");
	await setMode("off");
	assert.equal(await effective(a), "off");
});

it("归档保留审批选择，永久删除只清掉该会话的选择，重启后仍成立", async () => {
	const a = await sessionCalling("bash", { command: "true" });
	const b = await sessionCalling("bash", { command: "true" });
	await setMode("risky");
	await choose(a, "off");
	await choose(b, "risky");
	const store = await thingsStore(t.host, context);
	await asServer(async (ctx) => {
		const ref = await ctx.get(SessionMode, { session: a });
		const settings = await ctx.get(SettingsStore, {});
		await store.setArchived({ parent: home, workspace: a, archived: true }, ctx);
		await settings.set({ session: a, value: "off" }, ctx);
		await store.setArchived({ parent: home, workspace: a, archived: false }, ctx);
		assert.equal(ref.choice.value, "off");
		await store.removeWorkspace({ workspace: a }, ctx);
		await until(ref.choice, (value) => value === "inherit", within("session setting removed", ctx));
		// 模拟删除前已通过鉴权，删除回调完成后才到达存储的写入。
		await settings.set({ session: a, value: "off" }, ctx);
	});
	t = await t.restart(context);
	await asServer(async (ctx) => {
		const ref = await ctx.get(SessionMode, { session: a });
		assert.equal(ref.choice.value, "inherit");
		assert.equal(ref.mode.value, "risky");
	});
	assert.equal(await effective(b), "risky");
});

it("旧的只读和每次询问设置都归到逐个确认，不扩大为完全访问", async () => {
	const a = await sessionCalling("bash", { command: "true" });
	await asServer(async (ctx) => {
		const settings = await ctx.get(SettingsStore, {});
		await settings.set({ value: "read-only" }, ctx);
		await settings.set({ session: a, value: "all" }, ctx);
	});
	await asServer(async (ctx) => {
		assert.equal((await ctx.get(CommandMode, {})).mode.value, "risky");
		const mode = await ctx.get(SessionMode, { session: a });
		assert.equal(mode.mode.value, "risky");
	});
});

it("逐个确认拒绝清空根目录的命令，不弹审批", async () => {
	await setMode("risky");
	assert.match(
		lastToolResult(await send(await sessionCalling("bash", { command: "rm -rf /" }))),
		/Blocked by the approval rules/,
	);
	assert.equal(await inboxCount(), 0);
});

it("成员不能改会话模式，会话进程只能读取自己那一档", async () => {
	const session = await sessionCalling("bash", { command: "true" });
	const other = await sessionCalling("bash", { command: "true" });
	const guest = await person(t, { name: "Guest", in: [home] }, context);
	await choose(session, "off");
	await as({ kind: "worker", session }, async (ctx) => {
		const ref = await ctx.get(SessionMode, { session });
		assert.equal(ref.mode.value, "off");
		await assert.rejects(ref.setMode({ mode: "risky" }, ctx), { code: "forbidden" });
		await assert.rejects(ctx.get(SessionMode, { session: other }));
	});
	await assert.rejects(
		as(guest, async (ctx) => (await ctx.get(SessionMode, { session })).setMode({ mode: "off" }, ctx)),
	);
	assert.equal(await effective(session), "off");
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
	const args = { command: "rm -f check.txt" };
	const session = await sessionCalling("bash", args, [callAnswer("bash", args), "Second.", "Third."]);
	await choose(session, "risky");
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
	const session = await sessionCalling("bash", { command: "rm -f check.txt" });
	await choose(session, "risky");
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

async function deletionRequest(ctx: Ctx<PiRoamPrincipal>) {
	const guest = await person(t, { name: "小周", in: [] }, context);
	const pi = (await thingsStore(t.host, context)).pi;
	await put("waiting.txt");
	const command = `unlink "${join(folder, "waiting.txt")}"`;
	const provider = await testModelProvider(
		t,
		{ workspace: pi, by: owner, script: [callAnswer("bash", { command }), "答复"] },
		context,
	);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const group = await (await ctx.get(Bots, {})).createRoom(
		{ name: "项目", bots: [MAIN], model, people: [guest.person] },
		ctx,
	);
	await useFolder(ctx, group.session);
	return { guest, group };
}

it("群 Bot 等待审批时发言人被降权，批准也不能删除文件", async () => {
	await as(owner, async (ctx) => {
		const { guest, group } = await deletionRequest(ctx);
		const share = withTicks(await ctx.get(Workspace, { workspace: group.session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		await share.setRole({ party, role: "editor" }, ctx);
		await as(guest, async (c) => {
			const room = await c.get(Discussion, group);
			await room.send({ request: uuidv7(), text: "@Hooty 删除测试文件", privately: false }, c);
			const asked = await question();
			assert.equal(asked.conversation?.session, group.session);
			assert.ok(there("waiting.txt"));
			await share.setRole({ party, role: "participant" }, ctx);
			await (await ctx.get(Request, { request: asked.request })).answer!({ answer: { allow: true } }, ctx);
			const next = await until(
				room.thread,
				(q) => q.rows[0]?.kind === "reply" && ["done", "failed"].includes(q.rows[0].state),
				within("撤权后返回", c),
			);
			assert.ok(there("waiting.txt"));
			assert.match(next.rows[0]!.text, /未执行/u);
		});
	});
});

it("同一群 Bot 交错执行两人的请求，后发的无权请求先结束，先发的私聊按原身份恢复", async () => {
	await as(owner, async (ctx) => {
		const { guest, group } = await deletionRequest(ctx);
		const mine = await ctx.get(Discussion, group);
		await mine.send({ request: uuidv7(), text: "@Hooty 删除测试文件", privately: true }, ctx);
		const asked = await question();
		await as(guest, async (c) => {
			const room = await c.get(Discussion, group);
			await room.send({ request: uuidv7(), text: "@Hooty 删除测试文件", privately: false }, c);
			const reply = await until(
				room.thread,
				(q) => q.rows[0]?.kind === "reply" && q.rows[0].state === "done",
				within("后发先完成", c),
			);
			assert.match(reply.rows[0]!.text, /未执行/u);
			assert.equal(reply.rows.length, 2);
			assert.ok(there("waiting.txt"));
		});
		assert.equal(await inboxCount(), 1);
		await (await ctx.get(Request, { request: asked.request })).answer!({ answer: { allow: true } }, ctx);
		const branch = await until(
			mine.branch,
			(q) => q.rows[0]?.kind === "reply" && q.rows[0].state === "done",
			within("先发后完成", ctx),
		);
		assert.equal(branch.rows[0]!.text, "答复");
		assert.ok(!there("waiting.txt"));
	});
});

it("个人主聊天和独立话题遵守文稿明确授权，根 Admin 和 Agent 都不能替 Bot 补写权", async () => {
	const pi = (await thingsStore(t.host, context)).pi;
	const author = await person(t, { name: "文稿作者", in: [pi] }, context);
	const by = { kind: "person", person: author.person } as const;
	await as(owner, async (ctx) =>
		withTicks(await ctx.get(Workspace, { workspace: pi }), "share")!.setRole({ party: by, role: "editor" }, ctx),
	);
	const { workspace } = await asServer(async (ctx) =>
		makeWorkspace(
			await ctx.get(Things, {}),
			Project,
			{ workspace: pi, name: "其他项目", input: { folder: ids.folder(await mkdtemp(join(folder, "other-"))) }, by },
			ctx,
		),
	);
	const { thing } = await asServer(async (ctx) =>
		makeThing(
			await ctx.get(Things, {}),
			DocumentKind,
			{ workspace, name: "方案", input: { markdown: "原稿" }, by },
			ctx,
		),
	);
	const action = (markdown: string) =>
		callAnswer("codemode", {
			code: `return await tools.pi__markdown_documents__document__write({document:"${thing}",markdown:"${markdown}"});`,
		});
	const provider = await testModelProvider(
		t,
		{ workspace: pi, by: owner, script: [action("已编辑"), "Done.", action("越权写入"), "结束"] },
		context,
	);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	await as(author, async (ctx) => {
		const share = withTicks(await ctx.get(Workspace, { workspace }), "share")!;
		const doc = withTicks(await ctx.get(DocumentKind.contract, { workspace, thing }), "write")!;
		const party = { kind: "person", person: owner.person } as const;
		for (const kind of ["home", "topic"] as const) {
			const { session } = await as(owner, async (c) => (await c.get(Bots, {})).start({ bot: MAIN, kind, model }, c));
			// 私人会话不会出现在其他人的候选列表。用测试接口单独给 Agent 授权，真人使用正常的分享入口。
			const fixture = { kind: "plugin", plugin: ids.plugin("test.maker") } as const;
			const store = await thingsStore(t.host, context);
			const agent = { kind: "agent", session } as const;
			const grant = (role: "editor" | "viewer") =>
				store.setRole({ workspace, thing, party: agent, role, source: fixture, by: fixture }, context);
			await grant("editor");
			await share.setRole({ thing, party, role: "editor" }, ctx);
			await doc.writeText({ markdown: "原稿" }, ctx);
			const view = await send(session);
			assert.equal((await doc.readText({}, ctx)).markdown, "已编辑", lastToolResult(view));
			if (kind === "home") await share.setRole({ thing, party, role: "viewer" }, ctx);
			else await grant("viewer");
			await as(owner, async (c) => {
				const mine = await c.get(DocumentKind.contract, { workspace, thing });
				assert.ok(withTicks(mine, "write"));
				const feed = await mainOf(session, c);
				await withTicks(feed, "send")!.submit({ parts: ["再次编辑"], whenBusy: "steer", requestId: uuidv7() }, c);
				const after = await answerIn(session, "结束");
				assert.equal((await doc.readText({}, ctx)).markdown, "已编辑", lastToolResult(after));
			});
		}
	});
});
