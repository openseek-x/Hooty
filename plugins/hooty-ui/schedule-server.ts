// 定时任务的服务端：任务表和运行记录表、常驻调度循环、以主人身份建会话并投递提示词，以及页面用的实时对象。
//
// 调度循环每 15 秒看一次到期的任务：先在一个事务里占住“这个计划时间”（运行记录的主键是任务加计划时间，重复的
// 扫描、重启都不会触发两次），再以主人身份在任务选的地方建会话（或沿用同一个会话），通过 `SessionControl.send`
// 把提示词交给 AI。关机或休眠期间错过的任务只记一条 missed 跳过；上一轮还在跑时记一条 skipped 跳过；没人看着时
// 危险命令仍停在审批那里等主人回话，由现有的收件箱和通知提醒。

import {
	allow,
	and,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	type Ctx,
	constant,
	contribute,
	deny,
	EpochMs,
	epochNow,
	epochOf,
	eq,
	type FacetHost,
	forbidden,
	gt,
	type Host,
	invalid,
	lte,
	method,
	NO_TIME,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	PI_WORKSPACE,
	PersonId,
	queries,
	query,
	type Reference,
	reportError,
	SessionId,
	sessionOf,
	sleep,
	str,
	union,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callerKey, makeWorkspace, OwnerAccess, ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import {
	MAX_SCHEDULES,
	RUNS_KEPT,
	RunRow,
	type RunStatus,
	ScheduleChange,
	ScheduleInput,
	Schedules,
	SchedulesKind,
	type ScheduleRow,
	ScheduleView,
} from "./schedule.ts";
import { localTimeLabel, nextOccurrence, parseCron, timezoneOk } from "./schedule-cron.ts";

/** 多久扫一次到期的任务。 */
const TICK_MS = 15_000;
/** 晚于计划时间这么久还没触发（关机、休眠），就算错过：跳过并记一条 missed。 */
const LATE_MS = 5 * 60_000;
/** 每次最多处理多少个到期任务。 */
const DUE_PAGE = 50;
/** 一个任务在页面上最多看多少条运行记录。 */
const RUNS_SHOWN = 20;

/** 任务表：一个任务一行。 */
const ScheduleTable = hooty.table("schedules", {
	version: 1,
	columns: {
		id: str(),
		owner: PersonId,
		name: str(),
		prompt: str(),
		cron: str(),
		timezone: str(),
		mode: str<"new" | "same">(),
		place: WorkspaceId,
		/** “同一个会话”模式下正在用的会话；空串表示还没有。 */
		session: str(),
		enabled: bool(),
		nextRunAt: EpochMs,
		createdAt: EpochMs,
		updatedAt: EpochMs,
		lastScheduledFor: EpochMs,
		lastStatus: str(),
		lastStartedAt: EpochMs,
		lastSession: str(),
		lastError: str(),
	},
	key: ["id"],
	indexes: { by_owner: ["owner", "createdAt"], by_due: ["enabled", "nextRunAt"] },
});

/** 运行记录表：主键是任务加计划时间，同一个计划时间只会有一次记录。 */
const RunTable = hooty.table("schedule-runs", {
	version: 1,
	columns: {
		schedule: str(),
		scheduledFor: EpochMs,
		status: str<RunStatus>(),
		startedAt: EpochMs,
		session: str(),
		error: str(),
	},
	key: ["schedule", "scheduledFor"],
});

/** 本插件服务端自己用的存储对象。 */
export const ScheduleStore = hooty.local("schedule-store", {
	version: 1,
	params: {},
	members: {
		/** 主人的全部任务，新的在前（页面实时列表）。 */
		rows: queries(ScheduleView, { all: obj({ owner: PersonId }) }),
		create: method(obj({ id: str(), input: ScheduleInput, owner: PersonId, nextRunAt: EpochMs }), nul()),
		update: method(obj({ change: ScheduleChange, owner: PersonId, nextRunAt: EpochMs }), nul()),
		remove: method(obj({ id: str(), owner: PersonId }), nul()),
		setEnabled: method(obj({ id: str(), owner: PersonId, enabled: bool(), nextRunAt: EpochMs }), nul()),
		get: method(obj({ id: str() }), union([ScheduleView, nul()])),
		due: method(obj({ now: EpochMs }), arr(ScheduleView)),
		/**
		 * 占住计划时间 `scheduledFor`：写一条运行记录并把任务的 nextRunAt 推到下一次；已经有记录时什么都不写，返回 false。
		 * `nextRunAt` 不传（立即运行）时不动下一次计划时间。
		 */
		claim: method(
			obj({ id: str(), scheduledFor: EpochMs, status: str<RunStatus>(), startedAt: EpochMs, nextRunAt: opt(EpochMs) }),
			bool(),
		),
		/** 一次触发结束：更新运行记录和任务的“上次运行”字段；`remember` 为真时同时记下“同一个会话”用的会话。 */
		settle: method(
			obj({
				id: str(),
				scheduledFor: EpochMs,
				status: str<RunStatus>(),
				session: SessionId,
				error: str(),
				remember: bool(),
			}),
			nul(),
		),
		/** 最近一次运行用过的会话（没有则 null），用来判断上一轮是不是还在跑。 */
		lastSession: method(obj({ schedule: str() }), union([SessionId, nul()])),
		/** 一个任务最近几次运行记录，新的在前。 */
		runRows: method(obj({ schedule: str() }), arr(RunRow)),
	},
});

/** 把任务表的一行变成页面看的样子。 */
function viewOf(row: ScheduleRow): ScheduleView {
	return {
		id: row.id,
		name: row.name,
		prompt: row.prompt,
		cron: row.cron,
		timezone: row.timezone,
		mode: row.mode,
		place: row.place,
		session: row.session as SessionId,
		enabled: row.enabled,
		nextRunAt: row.nextRunAt,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		lastScheduledFor: row.lastScheduledFor,
		lastStatus: row.lastStatus,
		lastStartedAt: row.lastStartedAt,
		lastSession: row.lastSession as SessionId,
		lastError: row.lastError,
	};
}

/** 某个任务的运行记录，新的在前。 */
function runsOf(schedule: string) {
	return query(RunTable)
		.where((row) => eq(row.schedule, schedule))
		.orderBy((row) => row.scheduledFor, "desc");
}

const notFound = () =>
	invalid("args", "hooty: no such scheduled task", { message: messages.message("scheduleNotFound") });

const notOwner = () =>
	forbidden("hooty: only the owner manages scheduled tasks", { message: messages.message("scheduleOwnerOnly") });

/** 注册定时任务的服务端：存储、页面对象和调度循环。 */
export function serveSchedules(host: FacetHost<PiRoamPrincipal>): void {
	// 定时任务页的事物：只为了有一个带视图的事物，好让页面画在编码应用的主区域里。
	thingServer(host, SchedulesKind, { implement: () => ({}) });
	serveStore(host);
	serveRemote(host);
	serveScheduler(host);
}

function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ScheduleStore, (_params, self) => {
		const table = self.table(ScheduleTable);
		const runs = self.table(RunTable);
		return {
			rows: self.queries(
				table,
				{ map: viewOf },
				{
					all: ({ owner }: { owner: PersonId }) =>
						query(ScheduleTable)
							.where((row) => eq(row.owner, owner))
							.orderBy((row) => row.createdAt, "desc"),
				},
			),
			create: ({ id, input, owner, nextRunAt }, ctx) =>
				self.tx(async (tx) => {
					const mine = await tx.page(
						table,
						query(ScheduleTable).where((row) => eq(row.owner, owner)),
						MAX_SCHEDULES,
					);
					if (mine.items.length >= MAX_SCHEDULES)
						throw invalid("args", "hooty: too many scheduled tasks", {
							message: messages.message("scheduleLimit"),
						});
					const now = epochNow();
					tx.put(table, {
						id,
						owner,
						name: input.name,
						prompt: input.prompt,
						cron: input.cron,
						timezone: input.timezone,
						mode: input.mode,
						place: input.place,
						session: "",
						enabled: input.enabled,
						nextRunAt: input.enabled ? nextRunAt : NO_TIME,
						createdAt: now,
						updatedAt: now,
						lastScheduledFor: NO_TIME,
						lastStatus: "",
						lastStartedAt: NO_TIME,
						lastSession: "",
						lastError: "",
					});
					return null;
				}, ctx),
			update: ({ change, owner, nextRunAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id: change.id });
					if (row === undefined || row.owner !== owner) throw notFound();
					tx.update(table, { id: change.id }, {
						name: change.name,
						prompt: change.prompt,
						cron: change.cron,
						timezone: change.timezone,
						mode: change.mode,
						place: change.place,
						enabled: change.enabled,
						nextRunAt: change.enabled ? nextRunAt : NO_TIME,
						updatedAt: epochNow(),
						// 改成每次新建会话后，原来“同一个会话”用的会话不再沿用。
						...(change.mode === "new" ? { session: "" } : {}),
					});
					return null;
				}, ctx),
			remove: ({ id, owner }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) return null;
					if (row.owner !== owner) throw notFound();
					tx.delete(table, { id });
					tx.deleteWhere(runs, (row) => eq(row.schedule, id));
					return null;
				}, ctx),
			setEnabled: ({ id, owner, enabled, nextRunAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined || row.owner !== owner) throw notFound();
					tx.update(table, { id }, { enabled, nextRunAt: enabled ? nextRunAt : NO_TIME, updatedAt: epochNow() });
					return null;
				}, ctx),
			get: ({ id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					return row === undefined ? null : viewOf(row);
				}, ctx),
			due: ({ now }, ctx) =>
				self.tx(async (tx) => {
					const page = await tx.page(
						table,
						query(ScheduleTable)
							.where((row) => and(eq(row.enabled, true), gt(row.nextRunAt, NO_TIME), lte(row.nextRunAt, now)))
							.orderBy((row) => row.nextRunAt, "asc"),
						DUE_PAGE,
					);
					return page.items.map(viewOf);
				}, ctx),
			claim: ({ id, scheduledFor, status, startedAt, nextRunAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) return false;
					// 这个计划时间已经有记录了（上一次扫描、重启前已经触发过）：什么都不做。
					if ((await tx.get(runs, { schedule: id, scheduledFor })) !== undefined) return false;
					// 只留最近 RUNS_KEPT 条：插入前把更早的删掉。
					const kept = await tx.page(runs, runsOf(id), RUNS_KEPT);
					const oldest = kept.items.at(-1);
					if (oldest !== undefined)
						tx.deleteWhere(
							runs,
							(row) => and(eq(row.schedule, id), lte(row.scheduledFor, oldest.scheduledFor)),
						);
					tx.put(runs, { schedule: id, scheduledFor, status, startedAt, session: "", error: "" });
					tx.update(table, { id }, {
						...(nextRunAt === undefined ? {} : { nextRunAt }),
						lastScheduledFor: scheduledFor,
						lastStatus: status,
						lastStartedAt: startedAt,
						lastSession: "",
						lastError: "",
					});
					return true;
				}, ctx),
			settle: ({ id, scheduledFor, status, session, error, remember }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) return null;
					tx.update(runs, { schedule: id, scheduledFor }, { status, session, error });
					tx.update(table, { id }, {
						lastStatus: status,
						lastSession: session,
						lastError: error,
						...(remember && session !== "" ? { session } : {}),
					});
					return null;
				}, ctx),
			lastSession: ({ schedule }, ctx) =>
				self.tx(async (tx) => {
					const page = await tx.page(runs, runsOf(schedule), 10);
					const found = page.items.find((row) => row.session !== "")?.session;
					return found === undefined ? null : (found as SessionId);
				}, ctx),
			runRows: ({ schedule }, ctx) =>
				self.tx(async (tx) => {
					const page = await tx.page(runs, runsOf(schedule), RUNS_SHOWN);
					return page.items.map(({ scheduledFor, status, startedAt, session, error }) => ({
						scheduledFor,
						status,
						startedAt,
						session: session as SessionId,
						error,
					}));
				}, ctx),
		};
	});
}

function serveRemote(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Schedules,
		(_params, principal, _admitted, self) => {
			const store = self.get(ScheduleStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const person = principal.kind === "person" ? principal.person : undefined;
			const owner =
				person === undefined ? undefined : self.get(OwnerAccess, { callerKey: callerKey(principal) }).owner;
			const editable = owner === undefined ? constant(false) : self.derive([owner], ([is]) => is === true);
			const list = self.list("list", person === undefined ? [] : [[store.rows.all, { owner: person }]]).value;
			const ownerPerson = () => {
				if (owner?.value !== true || person === undefined) throw notOwner();
				return person;
			};
			const deps: Deps = { store, things, host: () => runtime.value.host };
			return {
				list,
				editable,
				create: async (input, ctx) => {
					const owner = ownerPerson();
					const { clean, next } = checked(input);
					await checkPlace(things, clean.place, ctx);
					await store.create(
						{ id: uuidv7(), input: clean, owner, nextRunAt: clean.enabled ? next : NO_TIME },
						ctx,
					);
					return null;
				},
				update: async (change, ctx) => {
					const owner = ownerPerson();
					const { clean, next } = checked(change);
					await checkPlace(things, clean.place, ctx);
					await store.update(
						{ change: { ...clean, id: change.id }, owner, nextRunAt: clean.enabled ? next : NO_TIME },
						ctx,
					);
					return null;
				},
				remove: async ({ id }, ctx) => {
					const owner = ownerPerson();
					await store.remove({ id, owner }, ctx);
					return null;
				},
				setEnabled: async ({ id, enabled }, ctx) => {
					const owner = ownerPerson();
					const row = await store.get({ id }, ctx);
					if (row === null) throw notFound();
					const nextRunAt = enabled ? nextAfter(row.cron, row.timezone) : NO_TIME;
					await store.setEnabled({ id, owner, enabled, nextRunAt }, ctx);
					return null;
				},
				runNow: async ({ id }, ctx) => {
					ownerPerson();
					const row = await store.get({ id }, ctx);
					if (row === null) throw notFound();
					await runNow(deps, row, ctx);
					return null;
				},
				runs: async ({ id }, ctx) => {
					ownerPerson();
					return store.runRows({ schedule: id }, ctx);
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person"
						? allow({})
						: deny("hooty: only people manage scheduled tasks"),
				),
		},
	);
}

/** 调度循环：随服务端常驻，每 15 秒扫一次。 */
function serveScheduler(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, hooty.id("scheduler"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const deps: Deps = {
			store: self.get(ScheduleStore, {}),
			things: self.get(Things, {}),
			host: () => runtime.value.host,
		};
		self.onLive(async (ctx) => {
			while (!aborted(ctx)) {
				try {
					await pass(deps, ctx);
				} catch (error) {
					if (!aborted(ctx)) reportError("hooty: a scheduled task pass failed", error, ctx);
				}
				try {
					await sleep(TICK_MS, ctx);
				} catch {
					return;
				}
			}
		});
	});
}

/** 立刻检查一次到期的任务。测试用它省去等 15 秒的轮询。 */
export async function checkDue(host: Host<PiRoamPrincipal>, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const store = await ctx.get(ScheduleStore, {});
	const things = await ctx.get(Things, {});
	await pass({ store, things, host: () => host }, ctx);
}

/** 一次扫描要用的东西。 */
type Deps = {
	readonly store: Reference<typeof ScheduleStore>;
	readonly things: Reference<typeof Things>;
	readonly host: () => Host<PiRoamPrincipal>;
};

async function pass(deps: Deps, ctx: Context): Promise<void> {
	const now = epochNow();
	const due = await deps.store.due({ now }, ctx);
	for (const row of due) {
		if (aborted(ctx)) return;
		try {
			await dueOne(deps, row, now, ctx);
		} catch (error) {
			if (!aborted(ctx)) reportError(`hooty: scheduled task ${row.id} could not be checked`, error, ctx);
		}
	}
}

/** 处理一个到期的任务：错过跳过、上一轮还在跑跳过，否则占住这个计划时间并触发。 */
async function dueOne(deps: Deps, row: ScheduleView, now: EpochMs, ctx: Context): Promise<void> {
	const scheduledFor = row.nextRunAt;
	const next = epochOf(nextOccurrence(row.cron, now, row.timezone) ?? 0);
	if (now - scheduledFor > LATE_MS) {
		await deps.store.claim({ id: row.id, scheduledFor, status: "missed", startedAt: now, nextRunAt: next }, ctx);
		return;
	}
	if (await previousBusy(deps, row, ctx)) {
		await deps.store.claim({ id: row.id, scheduledFor, status: "skipped", startedAt: now, nextRunAt: next }, ctx);
		return;
	}
	const claimed = await deps.store.claim(
		{ id: row.id, scheduledFor, status: "fired", startedAt: now, nextRunAt: next },
		ctx,
	);
	if (!claimed) return;
	await fire(deps, row, scheduledFor, ctx);
}

/** 上一轮是不是还在跑：同一个会话看任务记的会话，每次新建看最近一次运行建的会话。 */
async function previousBusy(deps: Deps, row: ScheduleView, ctx: Context): Promise<boolean> {
	const session =
		row.mode === "same" ? row.session : await deps.store.lastSession({ schedule: row.id }, ctx);
	if (session === null || session === "") return false;
	const facts = await deps.things.factsOf({ rows: [session] }, ctx);
	const summary = facts[0]?.summary as { readonly run?: unknown } | null | undefined;
	return summary?.run === "busy";
}

/** 立即运行一次：不检查上一轮是否在跑，也不改下一次计划时间。 */
async function runNow(deps: Deps, row: ScheduleView, ctx: Context): Promise<void> {
	const scheduledFor = epochNow();
	const claimed = await deps.store.claim({
		id: row.id,
		scheduledFor,
		status: "fired",
		startedAt: scheduledFor,
	}, ctx);
	if (!claimed) return;
	await fire(deps, row, scheduledFor, ctx);
}

/**
 * 以主人身份建会话（或沿用同一个会话），把提示词交给 AI，然后把结果记下来。
 * 建会话或发送失败时记 failed 和原因，不自动重试。
 */
async function fire(deps: Deps, row: ScheduleView, scheduledFor: EpochMs, ctx: Context): Promise<void> {
	let session: SessionId | "" = row.mode === "same" ? row.session : "";
	let status: RunStatus = "fired";
	let error = "";
	try {
		const owner = await deps.things.owner({}, ctx);
		// “同一个会话”用过的会话被删掉或归档了：重新建一个。
		if (session !== "" && (await deps.things.factsOf({ rows: [session] }, ctx)).length === 0) session = "";
		if (session === "") {
			const workspace = row.place === PI_WORKSPACE ? await deps.things.pi({}, ctx) : row.place;
			const made = await makeWorkspace(
				deps.things,
				SessionWorkspace,
				{
					workspace,
					name: sessionName(row, scheduledFor),
					input: {},
					by: { kind: "person", person: owner },
				},
				ctx,
			);
			session = sessionOf(made.workspace);
		}
		const target: SessionId = session;
		await deps.host().root(async (root) => {
			await (await root.get(SessionControl, { session: target })).send(
				{
					text: row.prompt,
					author: { kind: "plugin", plugin: hooty.name, name: row.name },
					// 同一个任务、同一个计划时间只投一次；重试也落在这一个请求号上。
					requestId: `hooty-schedule:${row.id}:${scheduledFor}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, ctx);
	} catch (cause) {
		status = "failed";
		error = errorOf(cause);
	}
	// 记结果用不会被取消的上下文：服务正在停也不把这一次的记录丢掉。
	await deps.store.settle(
		{ id: row.id, scheduledFor, status, session: session as SessionId, error, remember: row.mode === "same" },
		BACKGROUND_CONTEXT,
	);
}

/** 这次调用是不是已经取消了。写成函数，免得在循环里被 TypeScript 收窄成永远为假。 */
function aborted(ctx: Context): boolean {
	return ctx.abortSignal?.aborted === true;
}

/** 一次运行失败的原因，截短给页面看。 */
function errorOf(cause: unknown): string {
	const text = cause instanceof Error ? cause.message : String(cause);
	return text.slice(0, 500);
}

/** 新建会话的名字：任务名加本地时间，如“每日日报 · 12-25 09:00”。 */
function sessionName(row: ScheduleView, scheduledFor: number): string {
	const label = localTimeLabel(scheduledFor, row.timezone);
	const stamp = label.length >= 16 ? label.slice(5) : label;
	const base = row.name.length > 60 ? `${row.name.slice(0, 60)}…` : row.name;
	return stamp === "" ? base : `${base} · ${stamp}`;
}

/** 检查并整理页面提交的内容，同时算出下一次触发时间。 */
function checked<T extends ScheduleInput>(input: T): { readonly clean: T; readonly next: EpochMs } {
	const name = input.name.trim();
	if (name === "")
		throw invalid("args", "hooty: a scheduled task needs a name", {
			message: messages.message("scheduleNameNeeded"),
		});
	const prompt = input.prompt.trim();
	if (prompt === "")
		throw invalid("args", "hooty: a scheduled task needs something to do", {
			message: messages.message("schedulePromptNeeded"),
		});
	const cron = input.cron.trim();
	if (!parseCron(cron).ok)
		throw invalid("args", "hooty: the schedule isn't a valid cron expression", {
			message: messages.message("scheduleCronInvalid"),
		});
	const timezone = input.timezone.trim();
	if (!timezoneOk(timezone))
		throw invalid("args", "hooty: unknown timezone", {
			message: messages.message("scheduleTimezoneInvalid"),
		});
	const next = nextOccurrence(cron, epochNow(), timezone);
	if (next === null)
		throw invalid("args", "hooty: the schedule never comes due", {
			message: messages.message("scheduleCronNever"),
		});
	return { clean: { ...input, name, prompt, cron, timezone }, next: epochOf(next) };
}

/** 规则从现在起下一次触发的时间。 */
function nextAfter(cron: string, timezone: string): EpochMs {
	const next = nextOccurrence(cron, epochNow(), timezone);
	if (next === null)
		throw invalid("args", "hooty: the schedule never comes due", {
			message: messages.message("scheduleCronNever"),
		});
	return epochOf(next);
}

/** 选的地方得存在：全局（Pi），或一个还在的工作区。 */
async function checkPlace(things: Reference<typeof Things>, place: WorkspaceId, ctx: Context): Promise<void> {
	if (place === PI_WORKSPACE) return;
	const facts = await things.factsOf({ rows: [place] }, ctx);
	if (facts.length === 0)
		throw invalid("args", "hooty: that place doesn't exist", {
			message: messages.message("schedulePlaceMissing"),
		});
}
