// 定时任务的服务端：谁能管、内容校验、立即运行建会话并投提示词、每次新建与同一个会话、占位幂等、错过和上一轮还在跑时跳过。
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
	AllPeople,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type FolderPath,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	type SessionId,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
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
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	RUNS_KEPT,
	ScheduleHistory,
	type ScheduleInput,
	Schedules,
	type ScheduleView,
	TeamSchedules,
} from "../schedule.ts";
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
async function makeProject(
	name: string,
	provider: Awaited<ReturnType<typeof testModelProvider>>,
): Promise<WorkspaceId> {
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

const as = async <T>(who: PagePerson | PiRoamPrincipal, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	(await t.client(who as PiRoamPrincipal, context)).root(fn, context);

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
		const list = await until(s.list, ({ rows }) => rows.some((row) => row.id === id), within("the task", ctx));
		return list.rows.find((row) => row.id === id)!;
	});
}

async function waitRow(id: string, done: (row: ScheduleView) => boolean, what: string): Promise<ScheduleView> {
	return as(owner, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(s.list, ({ rows }) => rows.some((row) => row.id === id && done(row)), within(what, ctx));
		return list.rows.find((row) => row.id === id)!;
	});
}

/** 把任务的下一次运行时间拨到 `at`（测试跳过等到点）。 */
async function moveNextRun(id: string, at: number, who = owner): Promise<void> {
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		const row = await store.get({ id, owner: who.person }, ctx);
		assert.ok(row !== null);
		await store.update(
			{
				change: { id, fields: { enabled: row.enabled } },
				owner: who.person,
				plan: { cron: row.cron, timezone: row.timezone, nextRunAt: epochOf(at) },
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

it("查看者不能管理任务，编辑者提交的错误内容会被拒绝", async () => {
	const guest = await person(t, { name: "Guest", in: [home], role: "viewer" }, context);
	await as(guest, async (ctx) => {
		const s = await ctx.get(Schedules, {});
		const list = await until(s.list, () => true, ctx);
		assert.deepEqual(list.rows, []);
		assert.equal(s.editable.value, false);
		await assert.rejects(s.create(input(), ctx), refusedWith("forbidden", "scheduleNoAccess"));
		await assert.rejects(ctx.get(ScheduleHistory, { schedule: "any", screen: "guest" }), { code: "forbidden" });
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
			refusedWith("forbidden", "scheduleNoAccess"),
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

it("全局编辑者可在全局及继承项目创建，项目编辑者只能在本项目创建和运行", async () => {
	const global = await person(t, { name: "Global", in: [pi] }, context);
	const local = await person(t, { name: "Local", in: [home] }, context);
	await as(global, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		assert.equal(tasks.editable.value, true, "全局编辑者可创建任务");
		await tasks.create(input({ place: PI_WORKSPACE, enabled: false }), ctx);
		await tasks.create(input({ enabled: false }), ctx);
		await until(tasks.list, (list) => list.rows.length === 2, within("global tasks", ctx));
	});
	await as(local, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		assert.deepEqual(
			tasks.places.value.map((p) => p.place),
			[home],
		);
		assert.equal((await until(tasks.list, () => true, ctx)).rows.length, 0);
		await assert.rejects(
			tasks.create(input({ place: PI_WORKSPACE }), ctx),
			refusedWith("forbidden", "scheduleNoAccess"),
		);
		await tasks.create(input({ enabled: false }), ctx);
		const { rows } = await until(tasks.list, (list) => list.rows.length === 1, within("project task", ctx));
		const id = rows[0]!.id;
		await assert.rejects(
			tasks.update({ id, fields: { place: PI_WORKSPACE } }, ctx),
			refusedWith("forbidden", "scheduleNoAccess"),
		);
		await tasks.runNow({ id }, ctx);
		const result = (await tasks.runs({ id }, ctx))[0]!;
		assert.equal(result.status, "fired", result.error);
		const info = (await ctx.get(Workspace, { workspace: result.session })).info.value;
		assert.equal(info.parent, home);
		assert.ok(info.present && info.private, "个人任务创建的会话默认私有");
		assert.equal((await lastAnswer(result.session)).text, "hooty-answer");
	});
});

/** 通过工作区共享界面使用的授权方法改权限，验证已打开的列表也会更新。 */
async function changeRole(
	member: PagePerson,
	workspace: WorkspaceId,
	role: "viewer" | "participant" | "editor" | "admin" | "none",
) {
	await as(owner, async (ctx) => {
		const target = await ctx.get(Workspace, { workspace });
		assert.ok(target.setRole);
		await target.setRole({ party: { kind: "person", person: member.person }, role }, ctx);
	});
}

it("团队任务仅在授权范围内展示，管理员能停用和删除，但不能以创建者身份运行", async () => {
	const member = await person(t, { name: "Member", in: [home], role: "participant" }, context);
	const other = await person(t, { name: "Other", in: [home] }, context);
	const id = await create({ shared: true });
	await as(owner, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		await tasks.create(input({ name: "仅自己", enabled: false }), ctx);
		await tasks.create(input({ name: "全局团队", place: PI_WORKSPACE, shared: true, enabled: false }), ctx);
		await assert.rejects(
			tasks.update({ id, fields: { place: PI_WORKSPACE } }, ctx),
			refusedWith("invalid", "scheduleFixedPlace"),
		);
	});
	await as(other, async (ctx) => {
		const team = await ctx.get(TeamSchedules, { screen: "editor" });
		const list = await until(team.list, () => true, ctx);
		assert.deepEqual(
			list.rows.map((row) => row.name),
			["日报"],
		);
		assert.ok(!("lastError" in list.rows[0]!));
		await assert.rejects(team.pause({ id, place: home }, ctx), refusedWith("forbidden", "scheduleNoAccess"));
	});
	await as(member, async (ctx) => {
		const team = await ctx.get(TeamSchedules, { screen: "member" });
		const tasks = await ctx.get(Schedules, {});
		const held = await team.list.watch(ctx);
		assert.deepEqual(held.value.rows, []);
		await assert.rejects(tasks.create(input(), ctx), refusedWith("forbidden", "scheduleNoAccess"));
		await changeRole(member, home, "admin");
		await until(team.list, (l) => l.rows.length === 1, within("team visible", ctx));
		assert.equal(tasks.places.value[0]?.admin, true);
		await assert.rejects(
			tasks.update({ id, fields: { prompt: "更改内容" } }, ctx),
			refusedWith("invalid", "scheduleNotFound"),
		);
		await assert.rejects(tasks.runNow({ id }, ctx), refusedWith("invalid", "scheduleNotFound"));
		await assert.rejects(tasks.setEnabled({ id, enabled: true }, ctx), refusedWith("invalid", "scheduleNotFound"));
		await assert.rejects(ctx.get(ScheduleHistory, { schedule: id, screen: "team" }), { code: "forbidden" });
		await assert.rejects(team.remove({ id, place: PI_WORKSPACE }, ctx), refusedWith("forbidden", "scheduleNoAccess"));
		const mine = await as(owner, async (c) =>
			until((await c.get(Schedules, {})).list, (l) => l.rows.length === 3, c),
		);
		const privateId = mine.rows.find((r) => r.name === "仅自己")!.id;
		await assert.rejects(
			team.remove({ id: privateId, place: home }, ctx),
			refusedWith("invalid", "scheduleNotFound"),
		);
		await team.pause({ id, place: home }, ctx);
		assert.equal((await rowOf(id)).enabled, false);
		await changeRole(member, home, "viewer");
		await until(team.list, (l) => l.rows.length === 0, within("team revoked", ctx));
		await assert.rejects(team.remove({ id, place: home }, ctx), refusedWith("forbidden", "scheduleNoAccess"));
		await changeRole(member, home, "admin");
		await team.remove({ id, place: home }, ctx);
		await held.stop();
	});
	assert.equal(
		await asServer(async (ctx) => (await ctx.get(ScheduleStore, {})).get({ id, owner: owner.person }, ctx)),
		null,
	);
});

it("团队列表按屏幕翻页，项目权限收回后仍可查看有权访问的全局任务", async () => {
	const member = await person(t, { name: "Editor", in: [pi] }, context);
	await as(owner, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		for (let i = 0; i < 21; i++) {
			await tasks.create(input({ name: `任务 ${i}`, shared: true, enabled: false }), ctx);
		}
		await tasks.create(input({ place: PI_WORKSPACE, shared: true, enabled: false }), ctx);
	});
	await as(member, async (ctx) => {
		const first = await ctx.get(TeamSchedules, { screen: "first" });
		const second = await ctx.get(TeamSchedules, { screen: "second" });
		const a = await first.list.watch(ctx);
		const b = await second.list.watch(ctx);
		assert.equal(a.value.rows.length, 20);
		assert.equal(a.value.moreAfter, true);
		await first.more(ctx);
		const expanded = await until(first.list, (l) => l.rows.length === 22, within("next team page", ctx));
		assert.equal(new Set(expanded.rows.map((r) => r.id)).size, 22);
		assert.equal(expanded.moreAfter, false);
		assert.equal(second.list.value.rows.length, 20);
		await changeRole(member, home, "viewer");
		for (const page of [first, second]) {
			const visible = await until(page.list, (l) => l.rows.length === 1, within("only global remains", ctx));
			assert.equal(visible.rows[0]!.place, PI_WORKSPACE);
			assert.equal(visible.moreAfter, false);
		}
		await a.stop();
		await b.stop();
	});
});

it("最后一个项目撤权后，已打开的个人列表、团队任务和历史都停止提供内容", async () => {
	const member = await person(t, { name: "Local", in: [home] }, context);
	await create({ shared: true, enabled: false });
	await as(member, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		const team = await ctx.get(TeamSchedules, { screen: "open" });
		await tasks.create(input({ enabled: false }), ctx);
		const own = await tasks.list.watch(ctx);
		const shared = await team.list.watch(ctx);
		assert.equal(shared.value.rows.length, 1);
		const id = own.value.rows[0]!.id;
		const history = await ctx.get(ScheduleHistory, { schedule: id, screen: "open" });
		await changeRole(member, home, "none");
		await until(history.state, (state) => state.kind !== "live", within("no history", ctx));
		assert.throws(() => tasks.list.value, { code: "forbidden" });
		assert.throws(() => team.list.value, { code: "forbidden" });
		await assert.rejects(tasks.runNow({ id }, ctx), { code: "forbidden" });
		await own.stop();
		await shared.stop();
	});
});

it("项目降为参与者，即使原会话仍有权限也不能自动或手动投递", async () => {
	const member = await person(t, { name: "Project", in: [home] }, context);
	await as(member, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		await tasks.create(input({ mode: "same" }), ctx);
		const { rows } = await until(tasks.list, (l) => l.rows.length === 1, within("created", ctx));
		const id = rows[0]!.id;
		await tasks.runNow({ id }, ctx);
		const first = (await tasks.runs({ id }, ctx))[0]!;
		assert.equal(first.status, "fired", first.error);
		await lastAnswer(first.session);
		const history = await ctx.get(ScheduleHistory, { schedule: id, screen: "member" });
		await changeRole(member, home, "participant");
		await until(history.state, (state) => state.kind !== "live", within("project history lost", ctx));
		assert.deepEqual((await until(tasks.list, () => true, ctx)).rows, []);
		await assert.rejects(tasks.runNow({ id }, ctx), refusedWith("forbidden", "scheduleNoAccess"));
		await assert.rejects(
			tasks.update({ id, fields: { name: "改名" } }, ctx),
			refusedWith("forbidden", "scheduleNoAccess"),
		);
		await moveNextRun(id, epochNow(), member);
		await tick();
		const runs = await asServer(async (c) =>
			(await c.get(ScheduleStore, {})).runRows({ owner: member.person, schedule: id }, c),
		);
		assert.equal(runs[0]!.status, "failed");
		assert.match(runs[0]!.error, /cannot schedule/);
		await changeRole(member, home, "editor");
		const access = await ctx.get(SessionAccess, { session: first.session, callerKey: callerKey(member) });
		// 创建者在 Agent 上有单独的角色，仅降低会话角色未必收回发送权限。
		await changeRole(member, first.session, "viewer");
		const agent = access.answer.value?.agentThing;
		assert.ok(agent);
		await as(owner, async (c) => {
			const workspace = await c.get(Workspace, { workspace: first.session });
			assert.ok(workspace.setRole);
			await workspace.setRole({ party: { kind: "person", person: member.person }, role: "viewer", thing: agent }, c);
		});
		const canSend = await asServer(async (c) =>
			(
				await c.get(SessionAccess, { session: first.session, callerKey: callerKey(member) })
			).answer.value?.ticks.includes("send"),
		);
		assert.equal(canSend, false, "撤销 Agent 的发送权限");

		await tasks.runNow({ id }, ctx);
		const denied = (await tasks.runs({ id }, ctx))[0]!;
		assert.equal(denied.status, "failed");
		assert.match(denied.error, /cannot schedule/);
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
		(each) =>
			each.lastStatus === "fired" && each.lastSession === first.session && each.lastStartedAt > first.lastStartedAt,
		"the second run",
	);
	const answer = await lastAnswer(first.session, 2);
	assert.equal(answer.text, "hooty-answer");
});

it("更换项目或移走会话后，只向任务当前项目下的会话投递", async () => {
	const provider = await testModelProvider(t, { workspace: pi, by: owner, name: "B", script: ["项目 B"] }, context);
	const other = await makeProject("B", provider);
	const id = await create({ mode: "same" });
	await as(owner, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		await tasks.runNow({ id }, ctx);
		const first = await rowOf(id);
		await lastAnswer(first.session);
		await tasks.update({ id, fields: { place: other } }, ctx);
		// 模拟旧项目的投递结果在改项目后才写回。
		const finishFirst = () =>
			asServer(async (root) =>
				(await root.get(ScheduleStore, {})).settle(
					{
						id,
						scheduledFor: first.lastScheduledFor,
						status: "fired",
						error: "",
						session: first.session,
						place: first.place,
						mode: first.mode,
					},
					root,
				),
			);
		await finishFirst();
		assert.equal((await rowOf(id)).session, "");
		await tasks.runNow({ id }, ctx);
		const second = await rowOf(id);
		assert.notEqual(second.session, first.session);
		assert.equal((await ctx.get(Workspace, { workspace: second.session })).info.value.parent, other);
		assert.equal((await lastAnswer(second.session)).text, "项目 B");
		await finishFirst();
		assert.equal((await rowOf(id)).lastSession, second.session);

		const store = await thingsStore(t.host, ctx);
		await store.moveWorkspace({ parent: other, workspace: second.session, to: home }, ctx);
		await tasks.runNow({ id }, ctx);
		const third = await rowOf(id);
		assert.notEqual(third.session, second.session);
		assert.equal((await ctx.get(Workspace, { workspace: third.session })).info.value.parent, other);
		assert.equal((await lastAnswer(third.session)).text, "项目 B");
	});
});

it("旧扫描在停用、重设同一时刻、修改内容或时间之后都不能占位", async () => {
	const id = await create();
	const at = epochOf(epochNow() - 60_000);
	await moveNextRun(id, at);
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		const [scanned] = await store.due({ now: epochNow() }, ctx);
		assert.ok(scanned);
		const claim = (row: ScheduleView) =>
			store.claim(
				{
					id,
					scheduledFor: at,
					status: "fired",
					startedAt: epochNow(),
					plan: {
						updatedAt: row.updatedAt,
						lastScheduledFor: row.lastScheduledFor,
						lastSession: row.lastSession,
						nextRunAt: epochOf(at + 3_600_000),
					},
				},
				ctx,
			);
		await as(owner, async (client) => {
			const tasks = await client.get(Schedules, {});
			await tasks.setEnabled({ id, enabled: false }, client);
			assert.equal(await claim(scanned), null);
			assert.equal((await store.get({ id, owner: owner.person }, ctx))?.nextRunAt, 0);
			await tasks.setEnabled({ id, enabled: true }, client);
			await moveNextRun(id, at);
			assert.equal(await claim(scanned), null);
			const current = await rowOf(id);
			const changed = await tasks.update({ id, fields: { prompt: "改过的提示词" } }, client);
			assert.equal(changed.nextRunAt, at);
			assert.equal(await claim(current), null);
			const moved = await tasks.update({ id, fields: { cron: "0 12 * * *" } }, client);
			assert.equal(await claim(changed), null);
			assert.ok(moved.nextRunAt > epochNow());
			assert.equal((await store.get({ id, owner: owner.person }, ctx))?.nextRunAt, moved.nextRunAt);
			assert.deepEqual(await tasks.runs({ id }, client), []);
		});
	});
});

it("时区计算期间频率已变，拒绝写入按旧频率算出的时间", async () => {
	const id = await create();
	const first = await rowOf(id);
	const saved = await as(owner, async (ctx) =>
		(await ctx.get(Schedules, {})).update({ id, fields: { cron: "0 15 * * *" } }, ctx),
	);
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		await assert.rejects(
			store.update(
				{
					owner: owner.person,
					change: { id, fields: { timezone: "UTC" } },
					plan: { cron: first.cron, timezone: "UTC", nextRunAt: first.nextRunAt },
				},
				ctx,
			),
			refusedWith("invalid", "scheduleTimingChanged"),
		);
		assert.deepEqual(await store.get({ id, owner: owner.person }, ctx), saved);
	});
});

it("两端分别停用和改名，且改名不推迟已到期的任务", async () => {
	const id = await create();
	const due = epochOf(epochNow() - 60_000);
	await moveNextRun(id, due);
	await as(owner, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		const renamed = await tasks.update({ id, fields: { name: "月报" } }, ctx);
		assert.equal(renamed.nextRunAt, due);
		await as(owner, async (other) => (await other.get(Schedules, {})).setEnabled({ id, enabled: false }, other));
		const saved = await tasks.update({ id, fields: { name: "周报" } }, ctx);
		assert.equal(saved.enabled, false);
		assert.equal(saved.nextRunAt, 0);
		assert.equal(saved.name, "周报");
		await tasks.runNow({ id }, ctx);
		const manual = await rowOf(id);
		assert.equal(manual.lastStatus, "fired");
		assert.equal(manual.nextRunAt, 0);
		assert.equal(manual.enabled, false);
		// fired 只说明任务已投递。等本轮结束后再关闭测试宿主。
		assert.equal((await lastAnswer(manual.lastSession)).text, "hooty-answer");
	});
});

it("另一位所有者知道任务编号也不能订阅、读取或触发它", async () => {
	const id = await create({ enabled: false });
	const at = epochNow();
	await asServer(async (ctx) => {
		await (await ctx.get(ScheduleStore, {})).claim(
			{ id, owner: owner.person, scheduledFor: at, startedAt: at, status: "missed" },
			ctx,
		);
	});
	const other = await person(t, { name: "Other", in: [home] }, context);
	await (await thingsStore(t.host, context)).setOwner({ person: other.person, owner: true }, context);
	await as(other, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		assert.equal(tasks.editable.value, true);
		await assert.rejects(ctx.get(ScheduleHistory, { schedule: id, screen: "other" }), { code: "forbidden" });
		assert.deepEqual(await tasks.runs({ id }, ctx), []);
		await assert.rejects(tasks.runNow({ id }, ctx), refusedWith("invalid", "scheduleNotFound"));
	});
	assert.equal((await rowOf(id)).lastScheduledFor, at);
});

it("收回所有者权限后，已打开的任务列表和运行记录同步失效", async () => {
	const other = await person(t, { name: "Other", in: [home], role: "viewer" }, context);
	const store = await thingsStore(t.host, context);
	await store.setOwner({ person: other.person, owner: true }, context);
	await as(other, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		await tasks.create(input({ enabled: false }), ctx);
		const list = await tasks.list.watch(ctx);
		const { rows } = await until(tasks.list, (value) => value.rows.length === 1, within("own schedule", ctx));
		const id = rows[0]!.id;
		const history = await ctx.get(ScheduleHistory, { schedule: id, screen: "own" });
		const watch = await history.list.watch(ctx);
		await store.setOwner({ person: other.person, owner: false }, ctx);
		await until(history.state, (value) => value.kind !== "live", within("history revoked", ctx));
		await until(tasks.list, (value) => value.rows.length === 0, within("list cleared", ctx));
		await assert.rejects(tasks.runs({ id }, ctx), refusedWith("forbidden", "scheduleNoAccess"));
		await watch.stop();
		await list.stop();
	});
});

it("撤权后不借用机器主人的身份投递，重新授权后只投递下一次计划", async () => {
	const other = await person(t, { name: "Other", in: [home], role: "viewer" }, context);
	const people = await thingsStore(t.host, context);
	await people.setOwner({ person: other.person, owner: true }, context);
	const id = await as(other, async (ctx) => {
		const tasks = await ctx.get(Schedules, {});
		await tasks.create(input(), ctx);
		return (await until(tasks.list, (list) => list.rows.length === 1, ctx)).rows[0]!.id;
	});
	await people.setOwner({ person: other.person, owner: false }, context);
	const scheduled = epochNow() - 1000;
	await moveNextRun(id, scheduled, other);
	await tick();
	const runs = () =>
		asServer(async (ctx) => (await ctx.get(ScheduleStore, {})).runRows({ owner: other.person, schedule: id }, ctx));
	const first = (await runs())[0]!;
	assert.equal(first.status, "failed");
	assert.equal(first.session, "");
	assert.match(first.error, /cannot schedule/);
	await people.setOwner({ person: other.person, owner: true }, context);
	await moveNextRun(id, epochNow(), other);
	await tick();
	const history = await runs();
	assert.deepEqual(
		history.map((row) => row.status),
		["fired", "failed"],
	);
	assert.equal((await lastAnswer(history[0]!.session)).text, "hooty-answer");
});

it("永久移除人员只清理其任务和历史，保留机器主人的任务", async () => {
	const kept = await create({ enabled: false });
	const other = await person(t, { name: "Other", in: [home] }, context);
	const id = uuidv7();
	await asServer(async (ctx) => {
		const tasks = await ctx.get(ScheduleStore, {});
		const at = epochNow();
		await tasks.create({ id, owner: other.person, input: input(), nextRunAt: at }, ctx);
		await tasks.claim({ id, owner: other.person, scheduledFor: at, startedAt: at, status: "missed" }, ctx);
		const history = () => tasks.history.bySchedule.page({ schedule: id }, 1, ctx);
		assert.equal((await history()).items.length, 1);
		await as(owner, async (root) => (await root.get(AllPeople, {})).removePerson({ person: other.person }, root));
		const waiting = within("history removed", ctx);
		while ((await history()).items.length) await setImmediate(undefined, { signal: waiting.abortSignal });
		assert.equal(await tasks.get({ id, owner: other.person }, ctx), null);
		assert.ok(await tasks.get({ id: kept, owner: owner.person }, ctx));
		await tasks.create({ id, owner: other.person, input: input(), nextRunAt: at }, ctx);
		assert.equal(await tasks.get({ id, owner: other.person }, ctx), null);
	});
});

it("任务列表和归属查询走索引，运行记录首屏和翻页走主键，无临时排序", async (test) => {
	// 在临时服务的连接上检查 Chord 实际生成的查询，避免用手写的等价 SQL 代替。
	const plans: string[][] = [];
	const prepare = DatabaseSync.prototype.prepare;
	test.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
		if (sql.startsWith("SELECT") && sql.includes("hooty.ui.schedule-store:")) {
			plans.push(
				prepare
					.call(this, `EXPLAIN QUERY PLAN ${sql}`)
					.all()
					.map((step) => String(step.detail)),
			);
		}
		return prepare.call(this, sql);
	});
	const id = await create({ enabled: false, shared: true });
	await as(await person(t, { name: "editor", in: [pi] }, context), async (ctx) => {
		const team = await ctx.get(TeamSchedules, { screen: "plans" });
		assert.equal((await until(team.list, () => true, ctx)).rows.length, 1);
	});
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		const now = epochNow();
		for (let index = 0; index < 21; index++) {
			const at = epochOf(now - index);
			await store.claim({ id, owner: owner.person, scheduledFor: at, startedAt: at, status: "fired" }, ctx);
		}
	});
	await as(owner, async (ctx) => {
		const history = await ctx.get(ScheduleHistory, { schedule: id, screen: "plans" });
		const watch = await history.list.watch(ctx);
		assert.equal(watch.value.rows.length, 20);
		await history.more(ctx);
		await until(history.list, (list) => list.rows.length === 21, within("last run", ctx));
		await watch.stop();
	});
	const steps = plans.flat().join("\n");
	assert.ok(steps.includes("by_owner (owner=?)"), steps);
	assert.ok(steps.includes("by_team (scope=? AND place=?)"), steps);
	assert.ok(steps.includes("USING PRIMARY KEY (id=?)"), steps);
	assert.ok(steps.includes("USING PRIMARY KEY (schedule=?)"), steps);
	assert.ok(steps.includes("USING PRIMARY KEY (schedule=? AND scheduledFor<?)"), steps);
	assert.ok(!steps.includes("TEMP B-TREE"), steps);
});

it("只在超过上限时清理最早的运行记录，重启后仍按计划时间去重", async () => {
	const id = await create({ enabled: false });
	const begin = epochNow() - RUNS_KEPT;
	const claim = async (index: number) =>
		asServer(async (ctx) => {
			const at = epochOf(begin + index);
			return (await ctx.get(ScheduleStore, {})).claim(
				{ id, owner: owner.person, scheduledFor: at, startedAt: at, status: "fired" },
				ctx,
			);
		});
	for (let index = 0; index < RUNS_KEPT; index++) assert.ok(await claim(index));
	const latest = await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runs({ id }, ctx));
	assert.equal(latest.length, 20);
	assert.equal(latest[0]!.scheduledFor, begin + RUNS_KEPT - 1);
	await as(owner, async (ctx) => {
		const first = await ctx.get(ScheduleHistory, { schedule: id, screen: "first" });
		const other = await ctx.get(ScheduleHistory, { schedule: id, screen: "other" });
		const watching = await first.list.watch(ctx);
		const separate = await other.list.watch(ctx);
		assert.deepEqual(watching.value.rows, latest);
		assert.equal(watching.value.moreAfter, true);
		await first.more(ctx);
		await until(first.list, (list) => list.rows.length === 40, within("more runs", ctx));
		assert.deepEqual(other.list.value.rows, latest);
		await watching.stop();
		await separate.stop();
	});
	t = await t.restart(context);
	assert.equal(await claim(0), null);
	assert.ok(await claim(RUNS_KEPT));
	assert.equal(await claim(1), null);
	assert.ok(await claim(0));
	assert.equal(await claim(1), null);
});

it("手动运行恰好占了计划时间，自动扫描不重复投递且能继续调度", async () => {
	const id = await create();
	const at = epochOf(epochNow() - 60_000);
	await moveNextRun(id, at);
	await asServer(async (ctx) => {
		const store = await ctx.get(ScheduleStore, {});
		await store.claim({ id, owner: owner.person, scheduledFor: at, startedAt: at, status: "fired" }, ctx);
		await tick();
		const row = await store.get({ id, owner: owner.person }, ctx);
		assert.ok(row && row.nextRunAt > epochNow());
		assert.equal(row.lastSession, "");
		assert.equal((await store.runRows({ schedule: id, owner: owner.person }, ctx)).length, 1);
	});
});

it("同一个计划时间只占一次：重复扫描不会触发两次", async () => {
	const id = await create();
	const at = epochOf(epochNow() - 60_000);
	await moveNextRun(id, at);
	await Promise.all([tick(), tick()]);
	await tick();
	const row = await waitRow(id, (each) => each.lastStatus === "fired", "the fired run");
	assert.equal(row.lastScheduledFor, at);
	const runs = await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runs({ id }, ctx));
	assert.equal(runs.length, 1);
	assert.equal(runs[0]!.status, "fired");
	assert.equal(runs[0]!.scheduledFor, at);
	assert.equal((await lastAnswer(row.lastSession)).text, "hooty-answer");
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

it("每次新建：连续跳过超过历史保留上限，仍能识别等待审批的会话", async () => {
	const provider = await testModelProvider(
		t,
		{ workspace: pi, by: owner, name: "Busy", script: [callAnswer("bash", { command: "rm a.txt" }), "hooty-answer"] },
		context,
	);
	const place = await makeProject("Busy", provider);
	await writeFile(join(folder, "a.txt"), "x");
	const id = await create({ mode: "new", place });
	await as(owner, async (ctx) => (await ctx.get(Schedules, {})).runNow({ id }, ctx));
	const asked = await question();
	const first = await rowOf(id);
	const begin = epochNow() - 120_000;
	for (let index = 0; index <= RUNS_KEPT; index++) {
		await moveNextRun(id, begin + index);
		await tick();
	}
	const skipped = await rowOf(id);
	assert.equal(skipped.lastScheduledFor, begin + RUNS_KEPT);
	assert.equal(skipped.lastStatus, "skipped");
	assert.equal(skipped.lastSession, first.lastSession);
	await as(owner, async (ctx) => (await ctx.get(Request, { request: asked.request })).decline!({}, ctx));
	await lastAnswer(first.lastSession);
	await moveNextRun(id, epochNow() - 60_000);
	await tick();
	const next = await rowOf(id);
	assert.equal(next.lastStatus, "fired");
	assert.notEqual(next.lastSession, first.lastSession);
	const again = await question();
	await as(owner, async (ctx) => (await ctx.get(Request, { request: again.request })).decline!({}, ctx));
	await lastAnswer(next.lastSession);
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
