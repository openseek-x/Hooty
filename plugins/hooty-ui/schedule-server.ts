// 定时任务的服务端：任务表和运行记录表、常驻调度循环、以创建者身份建会话并投递提示词，以及页面用的实时对象。
//
// 调度循环每 15 秒看一次到期的任务：先在一个事务里占住“这个计划时间”（运行记录的主键是任务加计划时间，重复的
// 扫描、重启都不会触发两次），再以创建者身份在任务选的地方建会话（或沿用同一个会话），通过 `SessionControl.send`
// 把提示词交给 AI。关机或休眠期间错过的任务只记一条 missed 跳过；上一轮还在跑时记一条 skipped 跳过；没人看着时
// 危险命令仍停在审批那里等审批人回话，由现有的收件箱和通知提醒。

import {
	allow,
	and,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type ColumnsOf,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	deny,
	EpochMs,
	epochNow,
	epochOf,
	epochPlus,
	eq,
	evolveTable,
	type FacetHost,
	forbidden,
	gt,
	type Host,
	inArray,
	invalid,
	isChordError,
	lte,
	mayMake,
	method,
	NO_TIME,
	ne,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	PI_WORKSPACE,
	Pi,
	type PiRoamPrincipal,
	queries,
	query,
	type Reference,
	type RolePlaceRow,
	RolePlaces,
	type RowOf,
	reportError,
	SessionId,
	sessionOf,
	sleep,
	str,
	union,
	uuidv7,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	callerKey,
	OwnerAccess,
	People,
	PersonsRemoved,
	ServerRuntime,
	SessionAccess,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import {
	MAX_SCHEDULES,
	RUNS_KEPT,
	RunRow,
	type RunStatus,
	ScheduleChange,
	ScheduleHistory,
	ScheduleInput,
	ScheduleMode,
	type SchedulePlace,
	SchedulePlaces,
	type ScheduleRow,
	type ScheduleScope,
	Schedules,
	SchedulesKind,
	ScheduleView,
	TeamSchedules,
	TeamTask,
} from "./schedule.ts";
import { localTimeLabel, nextOccurrence, parseCron, timezoneOk } from "./schedule-cron.ts";

/** 多久扫一次到期的任务。 */
const TICK_MS = 15_000;
/** 晚于计划时间这么久还没触发（关机、休眠），就算错过：跳过并记一条 missed。 */
const LATE_MS = 5 * 60_000;
/** 每次最多处理多少个到期任务。 */
const DUE_PAGE = 50;
/** 每次展开多少条运行记录。 */
const RUNS_SHOWN = 20;

/** 任务表：一个任务一行。 */
export const ScheduleTableV1 = hooty.table("schedules", {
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

/** 已有任务保留所有者限制，避免升级使早已失去所有者身份的人重新开始执行。 */
export const ScheduleTable = evolveTable(ScheduleTableV1, (t) =>
	t.add("scope", str<ScheduleScope>({ default: "owner" })).index("by_team", ["scope", "place", "createdAt", "id"]),
);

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
	version: 5,
	params: {},
	members: {
		/** 本人可用的任务按创建时间排序，共享任务按位置分页。 */
		rows: queries(ScheduleView, { all: obj({ owner: PersonId, places: arr(WorkspaceId), legacy: bool() }) }),
		team: queries(TeamTask, { visible: obj({ owner: PersonId, places: arr(WorkspaceId) }) }),
		manageTeam: method(obj({ id: str(), place: WorkspaceId, action: oneOf("pause", "remove") }), nul()),
		owners: queries(obj({ owner: PersonId, place: WorkspaceId, scope: str<ScheduleScope>() }), {
			bySchedule: obj({ schedule: str() }),
		}),
		history: queries(RunRow, { bySchedule: obj({ schedule: str() }) }),
		create: method(obj({ id: str(), input: ScheduleInput, owner: PersonId, nextRunAt: EpochMs }), nul()),
		update: method(
			obj({
				change: ScheduleChange,
				from: opt(WorkspaceId),
				owner: PersonId,
				plan: opt(obj({ cron: str(), timezone: str(), nextRunAt: EpochMs })),
			}),
			ScheduleView,
		),
		remove: method(obj({ id: str(), owner: PersonId, from: WorkspaceId }), nul()),
		forget: method(obj({ owner: PersonId }), nul()),
		get: method(obj({ id: str(), owner: PersonId }), union([ScheduleView, nul()])),
		due: method(obj({ now: EpochMs }), arr(ScheduleView)),
		/**
		 * 自动执行须与扫描时的计划一致。手动运行传 owner 代替 plan，不推进下一次计划时间。
		 * 成功时返回占位时的任务，重复或计划已过期时返回 null。
		 */
		claim: method(
			obj({
				id: str(),
				owner: opt(PersonId),
				from: opt(WorkspaceId),
				scheduledFor: EpochMs,
				status: str<RunStatus>(),
				startedAt: EpochMs,
				plan: opt(
					obj({ updatedAt: EpochMs, lastScheduledFor: EpochMs, lastSession: SessionId, nextRunAt: EpochMs }),
				),
			}),
			union([obj({ task: ScheduleView, owner: PersonId }), nul()]),
		),
		/** 结算只更新自己的记录，不能把旧位置的会话绑到新位置。 */
		settle: method(
			obj({
				id: str(),
				scheduledFor: EpochMs,
				status: str<RunStatus>(),
				session: SessionId,
				error: str(),
				place: WorkspaceId,
				mode: ScheduleMode,
			}),
			nul(),
		),
		/** 一个任务最近几次运行记录，新的在前。 */
		runRows: method(obj({ schedule: str(), owner: PersonId, from: opt(WorkspaceId) }), arr(RunRow)),
	},
});

/** 把任务表的一行变成页面看的样子。 */
function viewOf(row: ScheduleRow): ScheduleView {
	return {
		id: row.id,
		scope: row.scope,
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

/** 存储列只写入会话编号或代表尚无会话的空串，和任务列表使用同一约定。 */
function runView({ scheduledFor, status, startedAt, session, error }: RowOf<ColumnsOf<typeof RunTable>>): RunRow {
	return { scheduledFor, status, startedAt, session: session as SessionId, error };
}

/** 以任务限定联合主键的第一列，再倒序读第二列。 */
function runsOf(schedule: string) {
	return query(RunTable)
		.where((row) => eq(row.schedule, schedule))
		.orderBy((row) => row.scheduledFor, "desc");
}

const notFound = () =>
	invalid("args", "hooty: no such scheduled task", { message: messages.message("scheduleNotFound") });

const noAccess = () =>
	forbidden("hooty: cannot schedule at this place", { message: messages.message("scheduleNoAccess") });

/** 注册定时任务的服务端：存储、页面对象和调度循环。 */
export function serveSchedules(host: FacetHost<PiRoamPrincipal>): void {
	// 定时任务页的事物：只为了有一个带视图的事物，好让页面画在编码应用的主区域里。
	thingServer(host, SchedulesKind, { implement: () => ({}) });
	serveStore(host);
	serveRemote(host);
	serveScheduler(host);
}

/** 同一毫秒的两次设置变更也要使旧扫描失效。 */
function changedAt(previous: EpochMs) {
	const now = epochNow();
	return now > previous ? now : epochPlus(previous, 1);
}

function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ScheduleStore, (_params, self) => {
		const table = self.table(ScheduleTable);
		const runs = self.table(RunTable);
		const people = self.get(People, {});
		const mine = (owner: PersonId) =>
			query(ScheduleTable)
				.where((row) => eq(row.owner, owner))
				.orderBy((row) => row.createdAt, "desc");
		const forget = ({ owner }: { owner: PersonId }, ctx: Context) =>
			self.tx(async (tx) => {
				// 和创建时的硬上限一致，每人最多 MAX_SCHEDULES 条，运行记录按联合主键前缀清理。
				const { items } = await tx.page(table, mine(owner), MAX_SCHEDULES);
				if (items.length) {
					tx.deleteWhere(runs, (row) =>
						inArray(
							row.schedule,
							items.map(({ id }) => id),
						),
					);
					tx.deleteWhere(table, (row) => eq(row.owner, owner));
				}
				return null;
			}, ctx);
		return {
			forget,
			rows: self.queries(
				table,
				{ map: viewOf },
				{
					// by_owner 限定本人最多 50 条任务，再按实时可用位置过滤。
					all: ({ owner, places, legacy }: { owner: PersonId; places: WorkspaceId[]; legacy: boolean }) =>
						query(ScheduleTable)
							.where((row) =>
								and(
									eq(row.owner, owner),
									inArray(row.place, places),
									...(legacy ? [] : [ne(row.scope, "owner")]),
								),
							)
							.orderBy((row) => row.createdAt, "desc"),
				},
			),
			team: self.queries(
				table,
				{
					reads: ["id", "name", "prompt", "place", "enabled", "cron", "timezone", "nextRunAt"],
					map: ({ id, name, prompt, place, enabled, cron, timezone, nextRunAt }) => ({
						id,
						name,
						prompt,
						place,
						enabled,
						cron,
						timezone,
						nextRunAt,
					}),
				},
				{
					// by_team 只看可创建会话的位置，自己的任务只在个人列表中出现。
					visible: ({ owner, places }: { owner: PersonId; places: WorkspaceId[] }) =>
						query(ScheduleTable)
							.where((row) => and(eq(row.scope, "team"), inArray(row.place, places), ne(row.owner, owner)))
							.orderBy((row) => row.place, "desc")
							.orderBy((row) => row.createdAt, "desc"),
				},
			),
			manageTeam: ({ id, place, action }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (!row || row.scope !== "team" || row.place !== place) throw notFound();
					if (action === "remove") {
						tx.delete(table, { id });
						tx.deleteWhere(runs, (r) => eq(r.schedule, id));
					} else if (row.enabled) {
						tx.update(table, { id }, { enabled: false, nextRunAt: NO_TIME, updatedAt: changedAt(row.updatedAt) });
					}
					return null;
				}, ctx),
			owners: self.queries(
				table,
				{ reads: ["owner", "place", "scope"], map: ({ owner, place, scope }) => ({ owner, place, scope }) },
				// 用任务主键检查归属，不读取提示词。
				{
					bySchedule: ({ schedule }: { schedule: string }) =>
						query(ScheduleTable).where((row) => eq(row.id, schedule)),
				},
			),
			history: self.queries(
				runs,
				{ map: runView },
				{
					bySchedule: ({ schedule }: { schedule: string }) => runsOf(schedule),
				},
			),
			create: async ({ id, input, owner, nextRunAt }, ctx) => {
				await self.tx(async (tx) => {
					const { items } = await tx.page(table, mine(owner), MAX_SCHEDULES);
					if (items.length >= MAX_SCHEDULES)
						throw invalid("args", "hooty: too many scheduled tasks", {
							message: messages.message("scheduleLimit"),
						});
					const now = epochNow();
					tx.put(table, {
						id,
						owner,
						scope: input.shared ? "team" : "personal",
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
				}, ctx);
				// 删除回调可能早于已获准的创建请求。只清除已移除的人员，单纯撤权保留任务。
				if ((await people.named({ person: owner }, BACKGROUND_CONTEXT)) === null)
					await forget({ owner }, BACKGROUND_CONTEXT);
				return null;
			},
			update: ({ change: { id, fields }, owner, from, plan }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined || row.owner !== owner || (from !== undefined && from !== row.place))
						throw notFound();
					if (row.scope === "team" && fields.place !== undefined && fields.place !== row.place)
						throw invalid("args", "hooty: a team task stays in its shared place", {
							message: messages.message("scheduleFixedPlace"),
						});
					if (Object.keys(fields).length === 0) return viewOf(row);
					const merged = { ...row, ...fields };
					// 时区和频率在事务外计算，另一端改了计算依据就不能写回过期时间。
					if (plan && (plan.cron !== merged.cron || plan.timezone !== merged.timezone))
						throw invalid("args", "hooty: scheduled task timing changed", {
							message: messages.message("scheduleTimingChanged"),
						});
					const changes = {
						...fields,
						nextRunAt: merged.enabled ? (plan?.nextRunAt ?? row.nextRunAt) : NO_TIME,
						updatedAt: changedAt(row.updatedAt),
						...(merged.place !== row.place || merged.mode !== row.mode ? { session: "", lastSession: "" } : {}),
					};
					tx.update(table, { id }, changes);
					return viewOf({ ...row, ...changes });
				}, ctx),
			remove: ({ id, owner, from }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) return null;
					if (row.owner !== owner || row.place !== from) throw notFound();
					tx.delete(table, { id });
					tx.deleteWhere(runs, (row) => eq(row.schedule, id));
					return null;
				}, ctx),
			get: ({ id, owner }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					return row?.owner === owner ? viewOf(row) : null;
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
			claim: ({ id, owner, from, scheduledFor, status, startedAt, plan }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) {
						if (plan) return null;
						throw notFound();
					}
					if (!plan && (row.owner !== owner || (from !== undefined && from !== row.place))) throw notFound();
					// 扫描和判忙都发生在事务外。停用、改计划或另一轮运行后，旧扫描不再有效。
					if (
						plan &&
						(!row.enabled ||
							row.nextRunAt !== scheduledFor ||
							row.updatedAt !== plan.updatedAt ||
							row.lastScheduledFor !== plan.lastScheduledFor ||
							row.lastSession !== plan.lastSession)
					)
						return null;
					// 手动运行恰好占了到点的毫秒时，自动任务仍须推进，不能一直卡在这个时间。
					if ((await tx.get(runs, { schedule: id, scheduledFor })) !== undefined) {
						if (plan) tx.update(table, { id }, { nextRunAt: plan.nextRunAt });
						return null;
					}
					// 按计划时间保留最新的 RUNS_KEPT 条。迟到的记录不能挤掉较新的手动运行。
					const kept = await tx.page(runs, runsOf(id), RUNS_KEPT);
					const oldest = kept.items[RUNS_KEPT - 1];
					if (oldest === undefined || scheduledFor > oldest.scheduledFor) {
						if (oldest) tx.delete(runs, { schedule: id, scheduledFor: oldest.scheduledFor });
						tx.put(runs, { schedule: id, scheduledFor, status, startedAt, session: "", error: "" });
					}
					tx.update(
						table,
						{ id },
						{
							...(plan && { nextRunAt: plan.nextRunAt }),
							lastScheduledFor: scheduledFor,
							lastStatus: status,
							lastStartedAt: startedAt,
							lastError: "",
						},
					);
					return { task: viewOf(row), owner: row.owner };
				}, ctx),
			settle: ({ id, scheduledFor, status, session, error, place, mode }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id });
					if (row === undefined) return null;
					tx.update(runs, { schedule: id, scheduledFor }, { status, session, error });
					if (row.lastScheduledFor !== scheduledFor) return null;
					const sameTarget = row.place === place && row.mode === mode && session !== "";
					tx.update(
						table,
						{ id },
						{
							lastStatus: status,
							lastError: error,
							// 独立保留最近一次实际使用的会话，连续跳过和历史淘汰都不会丢掉判忙依据。
							...(sameTarget && { lastSession: session }),
							...(sameTarget && mode === "same" && { session }),
						},
					);
					return null;
				}, ctx),
			runRows: ({ schedule, owner, from }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(table, { id: schedule });
					if (row?.owner !== owner || (from !== undefined && from !== row.place)) return [];
					const page = await tx.page(runs, runsOf(schedule), RUNS_SHOWN);
					return page.items.map(runView);
				}, ctx),
		};
	});
}

/** 会话选择器的同一份实时权限。用整份列表决定访问，不截断项目。 */
function schedulePlaces(rows: readonly RolePlaceRow[]): SchedulePlace[] {
	return rows
		.filter((row) => row.kind === Pi.name || row.kind === Project.name)
		.map((row) => ({
			place: row.kind === Pi.name ? PI_WORKSPACE : row.workspace,
			name: row.name,
			admin: row.role === "admin",
		}));
}

/** 仅接受全局空标识或项目。提交时以调用人的实时 Workspace 复核，不能靠上一次列表放行。 */
function checkPlace(ref: Reference<typeof Workspace>, place: WorkspaceId) {
	const info = ref.info.value;
	const made = withTicks(ref, "present", "make");
	if (
		ref.state.value.kind !== "live" ||
		!info.present ||
		info.kind !== (place === PI_WORKSPACE ? Pi.name : Project.name) ||
		!made ||
		!mayMake(made.makes.value, SessionWorkspace)
	)
		throw noAccess();
	return made;
}

async function atPlace(place: WorkspaceId, ctx: Ctx<PiRoamPrincipal>) {
	let ref: Reference<typeof Workspace>;
	try {
		ref = await ctx.get(Workspace, { workspace: place });
	} catch (error) {
		if (isChordError(error, "forbidden")) throw noAccess();
		throw error;
	}
	return checkPlace(ref, place);
}

/** 团队管理不修改他人的提示词，也不能以他人身份启动。 */
async function manageTeam(
	store: Reference<typeof ScheduleStore>,
	target: { id: string; place: WorkspaceId },
	action: "pause" | "remove",
	ctx: Ctx<PiRoamPrincipal>,
) {
	const place = await atPlace(target.place, ctx);
	if (!withTicks(place, "share")) throw noAccess();
	return store.manageTeam({ ...target, action }, ctx);
}

function serveRemote(host: FacetHost<PiRoamPrincipal>): void {
	// Chord 先启动查询，再挂接 self.follow。独立的权限对象让首次打开页面也能读到已挂接的查询参数。
	host.serve(
		SchedulePlaces,
		(_params, _principal, _admitted, self) => {
			const targets = self.get(RolePlaces, {
				under: PI_WORKSPACE,
				kind: "",
				containers: true,
				makes: SessionWorkspace.name,
				activity: false,
			});
			// listOf 只在跟随期间更新。失败时先清空范围，不能继续使用上一份授权。
			const places = self.follow<SchedulePlace[]>(async (observer, ctx) => {
				const watch = await targets.list.watch(ctx);
				watch.start(async (call, context) => {
					const value = call.kind === "value" ? schedulePlaces(call.value.rows) : [];
					observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, context);
					if (call.kind === "failed") observer.advance(call, context);
				});
				void watch.closed.then((end) => observer.end(end));
				return {
					value: schedulePlaces(watch.value.rows),
					detach: () => {
						void watch.stop();
					},
				};
			});
			return { places };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("hooty: only people view schedule places")),
		},
	);
	host.serve(
		ScheduleHistory,
		({ schedule }, _principal, _admitted, self) => {
			const store = self.get(ScheduleStore, {});
			const list = self.list("runs", [[store.history.bySchedule, { schedule }]], { first: RUNS_SHOWN });
			return { list: list.value, more: (ctx) => list.more(ctx) };
		},
		{
			admit: ({ schedule }, principal, self) => {
				const denied = deny("hooty: only the creator reads scheduled task history");
				if (principal.kind !== "person") return constant(denied);
				const { owner } = self.get(OwnerAccess, { callerKey: callerKey(principal) });
				const { places } = self.get(SchedulePlaces, {});
				const store = self.get(ScheduleStore, {});
				const task = self.liveQuery(store.owners.bySchedule, { schedule }, { first: 1 });
				return self.derive([owner, places, task], ([is, allowed, { rows }]) => {
					const row = rows[0];
					return row?.owner === principal.person &&
						(row.scope !== "owner" || is) &&
						allowed.some((p) => p.place === row.place)
						? allow({})
						: denied;
				});
			},
		},
	);
	host.serve(
		TeamSchedules,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw noAccess();
			const store = self.get(ScheduleStore, {});
			const { places } = self.get(SchedulePlaces, {});
			const visible = self.derive([places], ([allowed]) => ({
				owner: principal.person,
				places: allowed.map((p) => p.place),
			}));
			const list = self.list("team", [[store.team.visible, visible]], { first: RUNS_SHOWN });
			return {
				list: list.value,
				more: (ctx) => list.more(ctx),
				pause: (target, ctx) => manageTeam(store, target, "pause", ctx),
				remove: (target, ctx) => manageTeam(store, target, "remove", ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("hooty: only people view team schedules")),
		},
	);
	host.serve(
		Schedules,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw noAccess();
			const store = self.get(ScheduleStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const person = principal.person;
			const owner = self.get(OwnerAccess, { callerKey: callerKey(principal) }).owner;
			const { places } = self.get(SchedulePlaces, {});
			const editable = self.derive([places], ([allowed]) => allowed.length > 0);
			const mine = self.derive([places, owner], ([allowed, legacy]) => ({
				owner: person,
				places: allowed.map((p) => p.place),
				legacy,
			}));
			const list = self.list("list", [[store.rows.all, mine]]).value;
			const deps: Deps = { store, things, host: () => runtime.value.host };
			const own = async (id: string, ctx: Ctx<PiRoamPrincipal>) => {
				const row = await store.get({ id, owner: person }, ctx);
				if (!row) throw notFound();
				await atPlace(row.place, ctx);
				if (row.scope === "owner" && !owner.value) throw noAccess();
				return row;
			};
			const update = async ({ id, fields }: ScheduleChange, ctx: Ctx<PiRoamPrincipal>) => {
				const clean = checked(fields);
				if (clean.place !== undefined) await atPlace(clean.place, ctx);
				const row = await own(id, ctx);
				const args = { owner: person, from: row.place, change: { id, fields: clean } };
				if (clean.cron === undefined && clean.timezone === undefined && !clean.enabled)
					return store.update(args, ctx);
				const cron = clean.cron ?? row.cron;
				const timezone = clean.timezone ?? row.timezone;
				const plan = { cron, timezone, nextRunAt: nextAfter(cron, timezone) };
				return store.update({ ...args, plan }, ctx);
			};
			return {
				list,
				editable,
				places,
				create: async (input, ctx) => {
					const clean = checked(input);
					const next = nextAfter(clean.cron, clean.timezone);
					await atPlace(clean.place, ctx);
					await store.create(
						{ id: uuidv7(), input: clean, owner: person, nextRunAt: clean.enabled ? next : NO_TIME },
						ctx,
					);
					return null;
				},
				update,
				remove: async ({ id }, ctx) => {
					const row = await own(id, ctx);
					return store.remove({ id, owner: person, from: row.place }, ctx);
				},
				setEnabled: async ({ id, enabled }, ctx) => {
					await update({ id, fields: { enabled } }, ctx);
					return null;
				},
				runNow: async ({ id }, ctx) => {
					const row = await own(id, ctx);
					await runNow(deps, row, person, ctx);
					return null;
				},
				runs: async ({ id }, ctx) => {
					const row = await store.get({ id, owner: person }, ctx);
					if (!row) return [];
					await atPlace(row.place, ctx);
					if (row.scope === "owner" && !owner.value) throw noAccess();
					return store.runRows({ schedule: id, owner: person, from: row.place }, ctx);
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("hooty: only people manage scheduled tasks")),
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
		self.contribute(PersonsRemoved, async (persons, ctx) => {
			for (const owner of persons) await deps.store.forget({ owner }, ctx);
		});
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
	const plan = {
		updatedAt: row.updatedAt,
		lastScheduledFor: row.lastScheduledFor,
		lastSession: row.lastSession,
		nextRunAt: epochOf(nextOccurrence(row.cron, now, row.timezone) ?? 0),
	};
	let status: RunStatus = "fired";
	if (now - scheduledFor > LATE_MS) status = "missed";
	else if (await previousBusy(deps, row, ctx)) status = "skipped";
	const claimed = await deps.store.claim({ id: row.id, scheduledFor, status, startedAt: now, plan }, ctx);
	if (claimed && status === "fired") await fire(deps, claimed, scheduledFor, ctx);
}

/** 用户可以单独移动会话。归档或删除后，服务端也不能再持有这个工作区。 */
async function belongsTo(deps: Deps, session: SessionId, workspace: WorkspaceId, ctx: Context): Promise<boolean> {
	return deps.host().root(async (root) => {
		try {
			return (await root.get(Workspace, { workspace: session })).info.value.parent === workspace;
		} catch (error) {
			if (isChordError(error, "forbidden")) return false;
			throw error;
		}
	}, ctx);
}

/** 上一轮是不是还在跑：同一个会话看任务记的会话，每次新建看最近一次运行建的会话。 */
async function previousBusy(deps: Deps, row: ScheduleView, ctx: Context): Promise<boolean> {
	const session = row.mode === "same" ? row.session : row.lastSession;
	if (session === "") return false;
	const facts = await deps.things.factsOf({ rows: [session] }, ctx);
	const summary = facts[0]?.summary as { readonly run?: unknown } | null | undefined;
	if (summary?.run !== "busy") return false;
	const workspace = row.place === PI_WORKSPACE ? await deps.things.pi({}, ctx) : row.place;
	return belongsTo(deps, session, workspace, ctx);
}

/** 立即运行一次：不检查上一轮是否在跑，也不改下一次计划时间。 */
async function runNow(deps: Deps, row: ScheduleView, owner: PersonId, ctx: Context): Promise<void> {
	const scheduledFor = epochNow();
	const claimed = await deps.store.claim(
		{ id: row.id, from: row.place, owner, scheduledFor, status: "fired", startedAt: scheduledFor },
		ctx,
	);
	if (claimed) await fire(deps, claimed, scheduledFor, ctx);
}

/**
 * 以任务创建者身份建会话（或沿用同一个会话），把提示词交给 AI，然后把结果记下来。
 * 建会话或发送失败时记 failed 和原因，不自动重试。
 */
async function fire(
	deps: Deps,
	{ task: row, owner }: { task: ScheduleView; owner: PersonId },
	scheduledFor: EpochMs,
	ctx: Context,
): Promise<void> {
	let session: SessionId | "" = row.mode === "same" ? row.session : "";
	let status: RunStatus = "fired";
	let error = "";
	try {
		const host = deps.host();
		await host.root(async (root) => {
			const creator = await (await root.get(People, {})).named({ person: owner }, root);
			if (!creator) throw noAccess();
			const principal = { kind: "person", person: owner, name: creator.name } as const;
			const callerKey = callerKeyOf({ kind: "person", person: owner });
			const legacy = row.scope === "owner" ? await root.get(OwnerAccess, { callerKey }) : undefined;
			// 和手动新建会话使用同一个入口，角色和机器权限在提交时由工作区检查。
			await host.root(
				async (person) => {
					const parent = await atPlace(row.place, person);
					const workspace = parent.info.value.workspace;
					if (legacy && !legacy.owner.value) throw noAccess();
					if (session !== "" && !(await belongsTo(deps, session, workspace, ctx))) session = "";
					if (session === "") {
						const made = await parent.makeWorkspace(
							{
								kind: SessionWorkspace.name,
								name: sessionName(row, scheduledFor),
								input: row.scope === "personal" ? { shared: false } : {},
							},
							person,
						);
						session = sessionOf(made.workspace);
					}
					const current = await person.get(Workspace, { workspace: session });
					const access = await root.get(SessionAccess, { session, callerKey });
					const ensureSend = () => {
						checkPlace(parent, row.place);
						if (legacy && (legacy.state.value.kind !== "live" || !legacy.owner.value)) throw noAccess();
						if (
							current.state.value.kind !== "live" ||
							current.info.value.parent !== workspace ||
							access.state.value.kind !== "live" ||
							!access.answer.value?.ticks.includes("send")
						)
							throw noAccess();
					};
					ensureSend();
					const control = await root.get(SessionControl, { session });
					// 会话启动期间可能被移走或撤权，投递前再检查当前授权。
					ensureSend();
					await control.send(
						{
							text: row.prompt,
							author: { kind: "plugin", plugin: hooty.name, name: row.name },
							requestId: `hooty-schedule:${row.id}:${scheduledFor}`,
							whenBusy: "followUp",
						},
						root,
					);
				},
				root,
				{ principal },
			);
		}, ctx);
	} catch (cause) {
		status = "failed";
		error = errorOf(cause);
	}
	// 记结果用不会被取消的上下文：服务正在停也不把这一次的记录丢掉。
	await deps.store.settle(
		{ id: row.id, scheduledFor, status, session: session as SessionId, error, place: row.place, mode: row.mode },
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

/** 新建和局部编辑共用同一套校验规则，未提交的字段留给事务里的当前值。 */
function checked<T extends ScheduleChange["fields"]>(input: T): T {
	const name = input.name?.trim();
	if (name === "")
		throw invalid("args", "hooty: a scheduled task needs a name", {
			message: messages.message("scheduleNameNeeded"),
		});
	const prompt = input.prompt?.trim();
	if (prompt === "")
		throw invalid("args", "hooty: a scheduled task needs something to do", {
			message: messages.message("schedulePromptNeeded"),
		});
	const cron = input.cron?.trim();
	if (cron !== undefined && !parseCron(cron).ok)
		throw invalid("args", "hooty: the schedule isn't a valid cron expression", {
			message: messages.message("scheduleCronInvalid"),
		});
	const timezone = input.timezone?.trim();
	if (timezone !== undefined && !timezoneOk(timezone))
		throw invalid("args", "hooty: unknown timezone", {
			message: messages.message("scheduleTimezoneInvalid"),
		});
	return {
		...input,
		...(name !== undefined && { name }),
		...(prompt !== undefined && { prompt }),
		...(cron !== undefined && { cron }),
		...(timezone !== undefined && { timezone }),
	};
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
