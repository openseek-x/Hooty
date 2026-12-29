// 定时任务：服务端、网页和测试共用的约定。
//
// - `Schedules`：页面读写任务用的实时对象。位置跟随创建会话的权限，投递使用创建者的当前权限。
// - 任务的频率用标准 5 段 cron（见 `schedule-cron.ts`），时间按任务自己的时区算。
// - 一次运行的结果只记“有没有交给 AI”（fired）、失败（failed）、上次还没做完跳过（skipped）、错过（missed）；
//   AI 之后的进展在会话里看。

import {
	arr,
	bool,
	EpochMs,
	listOf,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	type ThingKind,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

/** 每人最多建多少个任务。 */
export const MAX_SCHEDULES = 50;
export const NAME_MAX = 80;
export const PROMPT_MAX = 4000;
export const CRON_MAX = 200;
export const TIMEZONE_MAX = 100;
/** 一个任务最多保留多少条运行记录；更早的在写新记录时清掉。 */
export const RUNS_KEPT = 100;

/** 每次新建会话，还是在同一个会话里继续。 */
export const MODES = ["new", "same"] as const;
export const ScheduleMode = oneOf(...MODES);
export type ScheduleMode = (typeof MODES)[number];

/** 运行记录的状态。`""` 只用在任务行的 lastStatus 上，表示还没运行过。 */
export const RUN_STATUSES = ["fired", "failed", "skipped", "missed"] as const;
export const RunStatus = oneOf(...RUN_STATUSES);
export type RunStatus = (typeof RUN_STATUSES)[number];

const SCHEDULE_FIELDS = {
	name: str({ min: 1, max: NAME_MAX }),
	prompt: str({ min: 1, max: PROMPT_MAX }),
	cron: str({ min: 1, max: CRON_MAX }),
	timezone: str({ min: 1, max: TIMEZONE_MAX }),
	mode: ScheduleMode,
	place: WorkspaceId,
	enabled: bool(),
};

/** 新建或修改任务时填的内容。 */
export const ScheduleInput = obj({ ...SCHEDULE_FIELDS, shared: opt(bool()) });
export type ScheduleInput = Static<typeof ScheduleInput>;

/** 只传本次编辑过的字段，避免旧表单覆盖另一端刚保存的设置。 */
export const ScheduleChange = obj({
	id: str(),
	fields: obj({
		name: opt(SCHEDULE_FIELDS.name),
		prompt: opt(SCHEDULE_FIELDS.prompt),
		cron: opt(SCHEDULE_FIELDS.cron),
		timezone: opt(SCHEDULE_FIELDS.timezone),
		mode: opt(SCHEDULE_FIELDS.mode),
		place: opt(SCHEDULE_FIELDS.place),
		enabled: opt(SCHEDULE_FIELDS.enabled),
	}),
});
export type ScheduleChange = Static<typeof ScheduleChange>;

/** 以编辑器打开时的值为准，后续列表刷新不改变本次编辑的起点。 */
export function scheduleChange(id: string, before: ScheduleInput, after: ScheduleInput): ScheduleChange {
	return {
		id,
		fields: {
			...(before.name !== after.name && { name: after.name }),
			...(before.prompt !== after.prompt && { prompt: after.prompt }),
			...(before.cron !== after.cron && { cron: after.cron }),
			...(before.timezone !== after.timezone && { timezone: after.timezone }),
			...(before.mode !== after.mode && { mode: after.mode }),
			...(before.place !== after.place && { place: after.place }),
			...(before.enabled !== after.enabled && { enabled: after.enabled }),
		},
	};
}

/** 一个任务，给页面看的样子。 */
const Scope = oneOf("owner", "personal", "team");
export type ScheduleScope = Static<typeof Scope>;
const VIEW_FIELDS = {
	/** 已升级的旧任务继续要求所有者身份，防止撤过权的任务自动恢复。 */
	scope: Scope,
	id: str(),
	name: str(),
	prompt: str(),
	cron: str(),
	timezone: str(),
	mode: ScheduleMode,
	/** 在哪个地方建会话：Pi 自己（全局，空串）或一个项目。 */
	place: WorkspaceId,
	/** “同一个会话”模式下正在用的会话；空串表示还没有。 */
	session: SessionId,
	enabled: bool(),
	/** 下一次计划运行的时间；没启用或算不出来时是 0。 */
	nextRunAt: EpochMs,
	createdAt: EpochMs,
	updatedAt: EpochMs,
	lastScheduledFor: EpochMs,
	/** 空串：还没运行过。 */
	lastStatus: str(),
	lastStartedAt: EpochMs,
	lastSession: SessionId,
	lastError: str(),
};
export const ScheduleView = obj(VIEW_FIELDS);
export type ScheduleView = Static<typeof ScheduleView>;

/** 任务表里的一行：多一个创建者；会话列存的是普通字符串（空串表示还没有），给页面看时再收窄成 SessionId。 */
export const ScheduleRow = obj({ owner: PersonId, ...VIEW_FIELDS, session: str(), lastSession: str() });
export type ScheduleRow = Static<typeof ScheduleRow>;

/** 一条运行记录。 */
export const RunRow = obj({
	scheduledFor: EpochMs,
	status: RunStatus,
	startedAt: EpochMs,
	session: SessionId,
	error: str(),
});
export type RunRow = Static<typeof RunRow>;

/** 每个屏幕独立翻页，只订阅正在查看的任务。 */
export const ScheduleHistory = hooty.remote("schedule-history", {
	version: 1,
	params: { schedule: str(), screen: str() },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { list: listOf(RunRow) },
	methods: { more: method() },
});

/** 可创建会话的位置，管理员可在这里停用和删除团队任务。 */
export const SchedulePlace = obj({ place: WorkspaceId, name: str(), admin: bool() });
export type SchedulePlace = Static<typeof SchedulePlace>;

/** 将按需订阅的工作区列表转成按调用人隔离的查询条件。 */
export const SchedulePlaces = hooty.remote("schedule-places", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { places: arr(SchedulePlace) },
	methods: {},
});

/** 任务详情只发给创建者。团队列表不带历史、会话地址和错误详情。 */
export const TeamTask = obj({
	id: str(),
	name: str(),
	prompt: str(),
	place: WorkspaceId,
	enabled: bool(),
	cron: str(),
	timezone: str(),
	nextRunAt: EpochMs,
});
export type TeamTask = Static<typeof TeamTask>;
const TeamTarget = obj({ id: str(), place: WorkspaceId });

/** 团队任务按屏幕分页，管理动作从服务端重新取得当前位置的共享权限。 */
export const TeamSchedules = hooty.remote("team-schedules", {
	version: 1,
	params: { screen: str() },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { list: listOf(TeamTask) },
	methods: { more: method(), pause: method(TeamTarget), remove: method(TeamTarget) },
});

/** 本人创建的任务和当前可创建会话的位置。 */
export const Schedules = hooty.remote("schedules", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		list: listOf(ScheduleView),
		editable: bool(),
		places: arr(SchedulePlace),
	},
	methods: {
		create: method(ScheduleInput),
		update: method(ScheduleChange, ScheduleView),
		remove: method(obj({ id: str() })),
		setEnabled: method(obj({ id: str(), enabled: bool() })),
		runNow: method(obj({ id: str() })),
		runs: method(obj({ id: str() }), arr(RunRow)),
	},
});

/**
 * 定时任务页这个事物的种类：Pi 里固定一个（插件建的），带一个视图，所以页面能画在编码应用的主区域里、保留左侧边栏。
 */
const schedulesKind = hooty.thing("schedules-page", {
	version: 1,
	seed: { name: "Scheduled tasks", input: {} },
	input: obj({}),
	// 只有一个给人们的查看许可：页面只从侧边栏入口进，不靠这个事物读写任何数据。
	ticks: { view: { label: messages.message("schedules"), for: "people", atLeast: viewer, gives: [] } },
});

// 单独标注导出：推断出来的类型带着上游没导出的内部类型，直接导出时声明检查会报错。
export const SchedulesKind: ThingKind = schedulesKind;

/** 定时任务页的视图编号。 */
export const SchedulesView = hooty.view("schedules-page");
