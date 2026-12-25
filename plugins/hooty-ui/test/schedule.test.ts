// 定时任务的服务端：谁能管、内容校验、立即运行建会话并投提示词、每次新建与同一个会话、占位幂等、错过和上一轮还在跑时跳过。
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type FolderPath,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	type SessionId,
	until,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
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
import { type ScheduleInput, type ScheduleView, Schedules } from "../schedule.ts";
import { checkDue, ScheduleStore } from "../schedule-server.ts";

const HOOTY = join(import.meta.dirname, "..");

let t: TestServer;
let folder: FolderPath;
let owner: PagePerson;
let home: WorkspaceId;
let pi: WorkspaceId;

beforeEach(async () => {
	folder = ids.folder(await mkdtemp(join(tmpdir(), "hooty-schedule-")));
	t = await testServer({ plugins: [HOOTY, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await asServer(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	const provider = await testModelProvider(t, { workspace: pi, by: owner, script: ["hooty-answer"] }, context);
	home = await makeProject("P", provider);
});

/** 一个项目，会话默认用 `provider` 的 faux-1 模型。 */
async function makeProject(name: string, provider: Awaited<ReturnType<typeof testModelProvider>>): Promise<WorkspaceId> {
	return asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: owner.person } as const;
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const at = { workspace: pi, name, input: { folder, model }, by };
		return (await makeWorkspace(things, Project, at, ctx)).workspace;
	});
}

afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
});

const input = (change: Partial<ScheduleInput> = {}): ScheduleInput => ({
	name: "日报",
	prompt: "写今天的日报",
	cron: "0 9 * * *",
	timezone: "Asia/Shanghai",
	mode: "new",
	place: home,
	enabled: true,
	...change,
});

const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> => t.host.root(fn, context);

const as = async <T>(
	who: PagePerson | PiRoamPrincipal,
	fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> => (await t.client(who as PiRoamPrincipal, context)).root(fn, context);

async function create(change: Partial<ScheduleInput> = {}): Promise<string> {
	return as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		await s.create(input(change), ctx);
		const list = await until(s.list, ({ rows }) => rows.length === 1, within("the new task", ctx));
		return list.rows[0]!.id;
	});
}

async function rowOf(id: string): Promise<ScheduleView> {
	return as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(
			s.list,
			({ rows }) => rows.some((row) => row.id === id),
			within("the task", ctx),
		);
		return list.rows.find((row) => row.id === id)!;
	});
}

async function waitRow(id: string, done: (row: ScheduleView) => boolean, what: string): Promise<ScheduleView> {
	return as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(
			s.list,
			({ rows }) => rows.some((row) => row.id === id && done(row)),
			within(what, ctx),
		);
		return list.rows.find((row) => row.id === id)!;
	});
}

/** 把任务的下一次运行时间拨到 `at`（测试跳过等到点）。 */
async function moveNextRun(id: string, at: number): Promise<void> {
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		const row = await store.get({ id }, ctx);
		assert.ok(row !== null);
		await store.update(
			{
				change: {
					id,
					name: row.name,
					prompt: row.prompt,
					cron: row.cron,
					timezone: row.timezone,
					mode: row.mode,
					place: row.place,
					enabled: row.enabled,
				},
				owner: owner.person,
				nextRunAt: epochOf(at),
			},
			ctx,
		);
	});
}

async function tick(): Promise<void> {
	await asServer((ctx) => checkDue(t.host, ctx));
}

/** 会话里第 `atLeast` 条回答和它前面的发送者；会话还在忙就等它空下来。 */
async function lastAnswer(session: SessionId, atLeast = 1): Promise<{ text: string; author: unknown }> {
	return asServer(async (ctx) => {
		const control = await ctx.get(SessionControl, { session });
		const signal = within("the answer", ctx).abortSignal;
		for (;;) {
			const now = await control.answer({ entries: 20 }, ctx);
			if (now.state === "idle" && now.answers.length >= atLeast) return now.answers.at(-1)!;
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, 50);
				signal?.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						reject(signal.reason ?? new Error("aborted"));
					},
					{ once: true },
				);
			});
		}
	});
}

function refusedWith(code: string, key: string) {
	return (error: { readonly code?: string; readonly details?: { readonly message?: { readonly key?: string } } }) => {
		assert.equal(error.code, code);
		assert.equal(error.details?.message?.key, key);
		return true;
	};
}

it("只有主人能管理；内容不对直接拒绝", async () => {
	const guest = await person(t, { name: "Guest", in: [home] }, context);
	await as(guest, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(s.list, () => true, ctx);
		assert.deepEqual(list.rows, []);
		assert.equal(s.editable.value, false);
		await assert.rejects(s.create(input(), ctx), refusedWith("forbidden", "scheduleOwnerOnly"));
	});
	await as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		assert.equal(s.editable.value, true);
		await assert.rejects(s.create(input({ name: "  " }), ctx), refusedWith("invalid", "scheduleNameNeeded"));
		await assert.rejects(s.create(input({ prompt: " " }), ctx), refusedWith("invalid", "schedulePromptNeeded"));
		await assert.rejects(s.create(input({ cron: "每天九点" }), ctx), refusedWith("invalid", "scheduleCronInvalid"));
		await assert.rejects(
			s.create(input({ timezone: "Mars/Olympus" }), ctx),
			refusedWith("invalid", "scheduleTimezoneInvalid"),
		);
		await assert.rejects(
			s.create(input({ place: uuidv7() as unknown as WorkspaceId }), ctx),
			refusedWith("invalid", "schedulePlaceMissing"),
		);
		await s.create(input({ name: "  日报  " }), ctx);
		const list = await until(s.list, ({ rows }) => rows.length === 1, within("the created task", ctx));
		const row = list.rows[0]!;
		assert.equal(row.name, "日报");
		assert.equal(row.enabled, true);
		assert.ok(row.nextRunAt > epochNow());
		assert.equal(row.session, "");
		assert.equal(row.lastStatus, "");
	});
});

it("立即运行：新建会话、把提示词发给 AI，并记下 fired", async () => {
	const id = await create({ name: "日报", prompt: "写今天的日报", mode: "new" });
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	const row = await waitRow(id, (each) => each.lastStatus === "fired" && each.lastSession !== "", "the first run");
	const first = row.lastSession;
	assert.notEqual(first, "");
	assert.equal(row.lastStartedAt > 0, true);
	const answer = await lastAnswer(first);
	assert.equal(answer.text, "hooty-answer");
	assert.deepEqual(answer.author, { kind: "plugin", plugin: "hooty.ui", name: "日报" });

	// 每次新建：再运行一次，换一个新会话。
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	const again = await waitRow(id, (each) => each.lastSession !== "" && each.lastSession !== first, "the second run");
	assert.notEqual(again.lastSession, first);
	assert.equal((await lastAnswer(again.lastSession)).text, "hooty-answer");
});

it("同一个会话：两次运行都在一个会话里继续", async () => {
	const id = await create({ name: "跟进", prompt: "接着看", mode: "same" });
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	const first = await waitRow(id, (each) => each.lastStatus === "fired" && each.lastSession !== "", "the first run");
	assert.equal(first.session, first.lastSession);
	await lastAnswer(first.session);

	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	await waitRow(
		id,
		(each) => each.lastStatus === "fired" && each.lastSession === first.session && each.lastStartedAt > first.lastStartedAt,
		"the second run",
	);
	const answer = await lastAnswer(first.session, 2);
	assert.equal(answer.text, "hooty-answer");
});

it("同一个计划时间只占一次：重复扫描不会触发两次", async () => {
	const id = await create();
	const at = epochOf(epochNow() - 60_000);
	await moveNextRun(id, at);
	await tick();
	await tick();
	const row = await waitRow(id, (each) => each.lastStatus === "fired", "the fired run");
	assert.equal(row.lastScheduledFor, at);
	const runs = await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runs({ id }, ctx));
	assert.equal(runs.length, 1);
	assert.equal(runs[0]!.status, "fired");
	assert.equal(runs[0]!.scheduledFor, at);
});

it("错过就跳过并记 missed；停用后不运行", async () => {
	const id = await create();
	const past = epochNow() - 10 * 60_000;
	await moveNextRun(id, past);
	await tick();
	const row = await waitRow(id, (each) => each.lastStatus === "missed", "the missed run");
	assert.ok(row.nextRunAt > epochNow());
	const runs = await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runs({ id }, ctx));
	assert.deepEqual(
		runs.map(({ scheduledFor, status }) => ({ scheduledFor, status })),
		[{ scheduledFor: epochOf(past), status: "missed" }],
	);

	// 停用：下一次时间清零，不再到期。
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).setEnabled({ id, enabled: false }, ctx));
	const off = await waitRow(id, (each) => !each.enabled, "the disabled task");
	assert.equal(off.nextRunAt, 0);
	await moveNextRun(id, epochNow() - 10 * 60_000);
	await tick();
	const still = await rowOf(id);
	assert.equal(still.lastStatus, "missed");
	assert.equal(still.enabled, false);
});

it("上一轮还在跑就跳过；跑完后再到期照常运行", async () => {
	const provider = await testModelProvider(
		t,
		{ workspace: pi, by: owner, name: "Busy", script: [callAnswer("bash", { command: "rm a.txt" }), "hooty-answer"] },
		context,
	);
	const busyHome = await makeProject("Busy", provider);
	await writeFile(join(folder, "a.txt"), "x");
	const id = await create({ name: "检查", prompt: "先删再答", mode: "same", place: busyHome });
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	const first = await waitRow(id, (each) => each.lastStatus === "fired" && each.session !== "", "the first run");
	const session = first.session;

	// 模型停在删除确认上，会话还在忙：到期扫描记 skipped。
	const asked = await question();
	await moveNextRun(id, epochNow() - 60_000);
	await tick();
	const skipped = await waitRow(id, (each) => each.lastStatus === "skipped", "the skipped run");
	assert.equal(skipped.session, session);
	// 回答确认，让这一轮结束。
	await as(owner, async (ctx) => (await ctx.get(Request, { request: asked.request })).decline!({}, ctx));
	await lastAnswer(session);

	// 再到期：这次正常触发，还用同一个会话。
	await moveNextRun(id, epochNow() - 60_000);
	await tick();
	const fired = await waitRow(
		id,
		(each) => each.lastStatus === "fired" && each.lastStartedAt > skipped.lastStartedAt,
		"the next fired run",
	);
	assert.equal(fired.session, session);
	assert.equal((await lastAnswer(session, 2)).text, "hooty-answer");
});

it("删除任务连同运行记录一起删掉", async () => {
	const id = await create();
	await moveNextRun(id, epochNow() - 10 * 60_000);
	await tick();
	await waitRow(id, (each) => each.lastStatus === "missed", "the missed run");
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).remove({ id }, ctx));
	await as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(s.list, ({ rows }) => rows.length === 0, within("the removed task", ctx));
		assert.equal(list.rows.length, 0);
		const runs = await s.runs({ id }, ctx);
		assert.deepEqual(runs, []);
	});
});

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
