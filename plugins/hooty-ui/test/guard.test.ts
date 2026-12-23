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
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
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
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { CommandMode, type Mode } from "../guard.ts";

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
async function sessionCalling(tool: string, args: Readonly<Record<string, string>>): Promise<SessionId> {
	const script = [callAnswer(tool, args), "Done."];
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
