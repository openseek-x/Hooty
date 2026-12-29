// 定时任务页：从侧边栏“新会话”下面的入口打开，画在编码应用的主区域里，左侧边栏保留。
// 它登记在 Pi 里那个固定的定时任务事物上（`SchedulesKind`），是一个带地址的视图。
// 列表、新建、修改和运行记录是页面里的几个地址（`new`、`edit/<编号>`、`runs/<编号>`）。
// 频率给的是简单选项（每小时 / 每天 / 工作日 / 每周 / 每月），也可以选“自定义”手写 cron；
// 存下来的仍是 cron 表达式。页面只管填写和展示；频率、时区、权限和数量上限都由服务端再检查一遍。

import { Button, Input, Switch, TextArea } from "@earendil-works/elanor-react";
import { type FacetSelf, idOf, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ArrowBackIcon,
	BoltIcon,
	CalendarMonthIcon,
	ConfirmSheet,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	HistoryIcon,
	type RouteShape,
	RowHeading,
	RowNote,
	thingPage,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useRolePlaces,
	useScreenId,
	useThings,
	useWorkspace,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./schedule.module.css";
import {
	CRON_MAX,
	NAME_MAX,
	PROMPT_MAX,
	type RunStatus,
	ScheduleHistory,
	type ScheduleMode,
	type SchedulePlace,
	type ScheduleScope,
	Schedules,
	SchedulesKind,
	SchedulesView,
	type ScheduleView,
	scheduleChange,
	TeamSchedules,
	type TeamTask,
	TIMEZONE_MAX,
} from "./schedule.ts";
import { localTimeLabel } from "./schedule-cron.ts";
import {
	clockText,
	cronOf,
	DAYS_OF_MONTH,
	type Frequency,
	frequencyOf,
	HOURS,
	MINUTES,
	WEEKDAY_ORDER,
	withKind,
} from "./schedule-frequency.ts";

/** 页面里的几个地址：列表、新建、修改、运行记录。 */
export type SchedulesRoute =
	| { readonly kind: "list" }
	| { readonly kind: "new" }
	| { readonly kind: "edit"; readonly id: string }
	| { readonly kind: "runs"; readonly id: string };

export const schedulesRoute: RouteShape<SchedulesRoute> = {
	parse: (segments) => {
		const [first, second, ...rest] = segments;
		if (first === undefined) return { value: { kind: "list" }, inner: [] };
		if (rest.length > 0) return undefined;
		if (first === "new" && second === undefined) return { value: { kind: "new" }, inner: [] };
		if (first === "edit" && second !== undefined) return { value: { kind: "edit", id: second }, inner: [] };
		if (first === "runs" && second !== undefined) return { value: { kind: "runs", id: second }, inner: [] };
		return undefined;
	},
	format: (value) => {
		switch (value.kind) {
			case "list":
				return [];
			case "new":
				return ["new"];
			case "edit":
				return ["edit", value.id];
			case "runs":
				return ["runs", value.id];
		}
	},
};

/** 登记定时任务页：Pi 里那个固定事物的唯一视图，编码应用在主区域里画它。 */
export function registerSchedules(self: FacetSelf): void {
	thingPage(self, SchedulesKind, {
		title: messages.message("schedules"),
		icon: () => <CalendarMonthIcon className={styles.kindIcon} />,
		views: [
			{
				id: SchedulesView,
				title: messages.message("schedules"),
				area: "main",
				component: SchedulesPage,
				route: schedulesRoute,
			},
		],
	});
}

/** 读 Pi 是什么用的那一项：它的编号。 */
const PI_INFO = ["info"] as const;

/** 只被邀请到项目时，全局是没有内容的上级，从可创建会话的项目打开继承的任务页。 */
export function SchedulesEntry() {
	const hold = useWorkspace(PI_WORKSPACE, PI_INFO);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const info = hold.held.data.info;
	return info.present ? <ScheduleLink workspace={info.workspace} /> : <ProjectEntry />;
}

function ProjectEntry() {
	const places = useRolePlaces(PI_WORKSPACE, { makes: SessionWorkspace });
	if (places.kind === "failed") return <ErrorLine text={places.error} />;
	if (places.kind !== "ready") return null;
	const project = places.rows.find((p) => p.kind === Project.name);
	return project ? <ScheduleLink workspace={project.workspace} /> : null;
}

/** 桌面和手机都在当前可见的工作区里找任务入口，加载时保留占位。 */
export function useSchedulesState(workspace: WorkspaceId) {
	const listed = useThings(workspace, { kind: SchedulesKind });
	if (listed.kind !== "ready") return listed;
	const thing = listed.rows.map((row) => idOf(SchedulesKind, row)).find((id) => id !== undefined);
	if (thing === undefined) return { kind: "absent" } as const;
	return { kind: "ready", target: { kind: "thing", workspace, thing } } as const;
}

function ScheduleLink({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const schedules = useSchedulesState(workspace);
	if (schedules.kind === "failed") return <ErrorLine text={schedules.error} />;
	if (schedules.kind === "unavailable") return null;
	if (schedules.kind !== "ready")
		return (
			<span aria-disabled="true" className={styles.entry} data-hooty-schedules="">
				<CalendarMonthIcon />
				<span className={styles.entryName}>{t("schedules")}</span>
			</span>
		);
	return (
		<a className={styles.entry} data-hooty-schedules="" href={links.href(schedules.target)}>
			<CalendarMonthIcon />
			<span className={styles.entryName}>{t("schedules")}</span>
		</a>
	);
}

const LIST = ["list"] as const;
const READ = ["list", "editable", "places"] as const;
const PLACES = ["places"] as const;

/** 表单里正在填的内容；`id` 没有表示新建。`custom` 是页面上的状态：选了“自定义”就一直手写 cron，哪怕写出来正好是常用频率。 */
type Draft = {
	readonly id?: string;
	readonly name: string;
	readonly prompt: string;
	readonly cron: string;
	readonly custom: boolean;
	readonly timezone: string;
	readonly mode: ScheduleMode;
	readonly place: WorkspaceId;
	readonly enabled: boolean;
	readonly scope: ScheduleScope;
};

function blank(place: WorkspaceId): Draft {
	return {
		name: "",
		prompt: "",
		cron: "0 9 * * *",
		custom: false,
		timezone: browserTimezone(),
		mode: "new",
		place,
		scope: "personal",
		enabled: true,
	};
}

function draftOf(row: ScheduleView): Draft {
	return {
		id: row.id,
		name: row.name,
		prompt: row.prompt,
		cron: row.cron,
		custom: frequencyOf(row.cron).kind === "custom",
		timezone: row.timezone,
		mode: row.mode,
		place: row.place,
		scope: row.scope,
		enabled: row.enabled,
	};
}

/** 浏览器认得的时区；认不出来时退回 UTC。 */
function browserTimezone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}

/** 开始编辑时确定初始位置，撤权不把未提交的内容偷偷移到其他项目。 */
function NewSchedule({ onDone }: { readonly onDone: () => void }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Schedules, {}, PLACES);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <RowNote>{hold.why ?? t("scheduleNoAccess")}</RowNote>;
	const places = hold.held.data.places;
	const first = places.find((p) => p.place === PI_WORKSPACE) ?? places[0];
	if (!first) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	return <ScheduleForm initial={blank(first.place)} onDone={onDone} />;
}

const scopeLabel = { owner: "scheduleLegacy", personal: "schedulePersonal", team: "scheduleTeam" } as const;
const scopeHint = { owner: "scheduleLegacyHint", personal: "schedulePersonalHint", team: "scheduleTeamHint" } as const;

function statusWord(
	t: (
		key: "scheduleStatusFired" | "scheduleStatusFailed" | "scheduleStatusSkipped" | "scheduleStatusMissed",
	) => string,
	status: RunStatus,
): string {
	switch (status) {
		case "fired":
			return t("scheduleStatusFired");
		case "failed":
			return t("scheduleStatusFailed");
		case "skipped":
			return t("scheduleStatusSkipped");
		case "missed":
			return t("scheduleStatusMissed");
	}
}

/** 星期几的名称。 */
type WeekdayWords =
	| "scheduleWeekday0"
	| "scheduleWeekday1"
	| "scheduleWeekday2"
	| "scheduleWeekday3"
	| "scheduleWeekday4"
	| "scheduleWeekday5"
	| "scheduleWeekday6";

function weekdayName(t: (key: WeekdayWords) => string, day: number): string {
	switch (day) {
		case 0:
			return t("scheduleWeekday0");
		case 1:
			return t("scheduleWeekday1");
		case 2:
			return t("scheduleWeekday2");
		case 3:
			return t("scheduleWeekday3");
		case 4:
			return t("scheduleWeekday4");
		case 5:
			return t("scheduleWeekday5");
		default:
			return t("scheduleWeekday6");
	}
}

/** 一个频率用一句话说出来，比如“每天 09:00”“每周一 09:00”。 */
function FrequencyText({ cron }: { readonly cron: string }) {
	const { t } = useMessages(messages);
	const frequency = frequencyOf(cron);
	switch (frequency.kind) {
		case "hourly":
			return <>{t("scheduleEveryHour", frequency.minute)}</>;
		case "daily":
			return <>{t("scheduleEveryDay", clockText(frequency.hour, frequency.minute))}</>;
		case "weekdays":
			return <>{t("scheduleEveryWeekday", clockText(frequency.hour, frequency.minute))}</>;
		case "weekly":
			return (
				<>
					{t("scheduleEveryWeek", weekdayName(t, frequency.weekday), clockText(frequency.hour, frequency.minute))}
				</>
			);
		case "monthly":
			return <>{t("scheduleEveryMonth", frequency.day, clockText(frequency.hour, frequency.minute))}</>;
		case "custom":
			return <>{t("scheduleCustom", frequency.cron)}</>;
	}
}

function SchedulesPage({ route }: { readonly route: ViewRoute<SchedulesRoute> }) {
	const { t } = useMessages(messages);
	const value = route.value;
	const toList = () => route.replace({ kind: "list" });
	if (value.kind === "list")
		return (
			<Page>
				<header className={styles.head}>
					<span aria-hidden="true" className={styles.headIcon}>
						<CalendarMonthIcon />
					</span>
					<div className={styles.headText}>
						<h1 className={styles.title}>{t("schedules")}</h1>
						<p className={styles.note}>{t("scheduleNote")}</p>
					</div>
				</header>
				<ScheduleList
					onEdit={(row) => route.go({ kind: "edit", id: row.id })}
					onNew={() => route.go({ kind: "new" })}
					onRuns={(row) => route.go({ kind: "runs", id: row.id })}
				/>
			</Page>
		);
	return (
		<Page>
			<header className={styles.subHead}>
				<Button
					data-hooty-schedule-back=""
					density="compact"
					hierarchy="tertiary"
					iconStart={<ArrowBackIcon />}
					onClick={toList}
					type="button"
				>
					{t("scheduleBack")}
				</Button>
			</header>
			{value.kind === "new" ? (
				<>
					<h1 className={styles.title}>{t("scheduleNew")}</h1>
					<NewSchedule onDone={toList} />
				</>
			) : (
				<Existing id={value.id} kind={value.kind} onDone={toList} />
			)}
		</Page>
	);
}

function Page({ children }: { readonly children: ReactNode }) {
	return (
		<div className={styles.screen} data-hooty-schedules-page="">
			<div className={styles.page}>{children}</div>
		</div>
	);
}

/** 修改或运行记录：从列表里找到这个任务再显示；找不到（删掉了或地址写错了）就说没有。 */
function Existing({
	id,
	kind,
	onDone,
}: {
	readonly id: string;
	readonly kind: "edit" | "runs";
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(Schedules, {}, LIST);
	const held = hold.kind === "ready" ? hold.held : undefined;
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <RowNote>{hold.why ?? t("scheduleNoAccess")}</RowNote>;
	if (held === undefined) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	const row = held.data.list.rows.find((entry) => entry.id === id);
	if (row === undefined)
		return (
			<>
				<h1 className={styles.title}>{t(kind === "edit" ? "scheduleEdit" : "scheduleRuns")}</h1>
				<RowNote>{t("scheduleNotFound")}</RowNote>
			</>
		);
	return (
		<>
			<h1 className={styles.title}>{kind === "edit" ? t("scheduleEdit") : `${row.name} · ${t("scheduleRuns")}`}</h1>
			{kind === "edit" ? <ScheduleForm initial={draftOf(row)} key={row.id} onDone={onDone} /> : <Runs row={row} />}
		</>
	);
}

function ScheduleList({
	onEdit,
	onNew,
	onRuns,
}: {
	readonly onEdit: (row: ScheduleView) => void;
	readonly onNew: () => void;
	readonly onRuns: (row: ScheduleView) => void;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(Schedules, {}, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [deleting, setDeleting] = useState<ScheduleView>();
	const links = useLinks();
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <RowNote>{hold.why ?? t("scheduleNoAccess")}</RowNote>;
	if (held === undefined) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	const { list, editable, places: projects } = held.data;
	if (!editable) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	const rows = list.rows;
	const byPlace = new Map(projects.map((p) => [p.place, p]));
	return (
		<div className={styles.list} data-hooty-schedules-list="">
			<div className={styles.listHead}>
				<RowHeading>{t("scheduleMine")}</RowHeading>
				<Button data-hooty-schedule-new="" hierarchy="primary" iconStart={<AddIcon />} onClick={onNew}>
					{t("scheduleNew")}
				</Button>
			</div>
			{action.error !== undefined ? <ErrorLine text={action.error} /> : null}
			{rows.length === 0 ? (
				<RowNote>{t("scheduleEmpty")}</RowNote>
			) : (
				rows.map((row) => {
					const session = row.mode === "same" ? row.session : row.lastSession;
					return (
						<article className={styles.card} data-hooty-schedule={row.id} key={row.id}>
							<header className={styles.cardHead}>
								<div className={styles.cardTitle}>
									<h3 className={styles.name}>{row.name}</h3>
									<span className={styles.hint}>{t(scopeLabel[row.scope])}</span>
									<p className={styles.prompt}>{row.prompt}</p>
								</div>
								<Switch.Root
									aria-label={t("scheduleEnabled")}
									checked={row.enabled}
									data-hooty-schedule-toggle={row.id}
									disabled={action.pending}
									onCheckedChange={(on) =>
										void action.run((ctx) => held.plain.setEnabled({ id: row.id, enabled: on }, ctx))
									}
								>
									<Switch.Thumb />
								</Switch.Root>
							</header>
							<dl className={styles.meta}>
								<div className={styles.metaItem}>
									<dt>{t("scheduleFrequency")}</dt>
									<dd data-hooty-schedule-freq={row.id}>
										<FrequencyText cron={row.cron} />
										<span className={styles.metaSub}>{row.timezone}</span>
									</dd>
								</div>
								<div className={styles.metaItem}>
									<dt>{t("scheduleWhere")}</dt>
									<dd>
										{row.place === PI_WORKSPACE
											? t("scheduleGlobal")
											: (byPlace.get(row.place)?.name ?? t("schedulePlaceGone"))}
										<span className={styles.metaSub}>
											{t(row.mode === "same" ? "scheduleModeSame" : "scheduleModeNew")}
										</span>
									</dd>
								</div>
								<div className={styles.metaItem}>
									<dt>{t("scheduleWhen")}</dt>
									<dd data-hooty-schedule-next={row.id}>
										{!row.enabled
											? t("scheduleOff")
											: row.nextRunAt > 0
												? localTimeLabel(row.nextRunAt, row.timezone)
												: t("scheduleNever")}
									</dd>
								</div>
							</dl>
							<p className={styles.status} data-hooty-schedule-last={row.id} data-status={row.lastStatus}>
								{row.lastStatus === ""
									? t("scheduleLastNone")
									: t(
											"scheduleLastRun",
											statusWord(t, row.lastStatus as RunStatus),
											localTimeLabel(
												row.lastStartedAt > 0 ? row.lastStartedAt : row.lastScheduledFor,
												row.timezone,
											),
										)}
								{session !== "" ? (
									<a
										className={styles.sessionLink}
										data-hooty-schedule-session={row.id}
										href={links.href({ kind: "workspace", workspace: session })}
									>
										{t("scheduleOpenSession")}
									</a>
								) : null}
							</p>
							{row.lastStatus === "failed" && row.lastError !== "" ? (
								<p className={styles.errorText}>{row.lastError}</p>
							) : null}
							{row.lastStatus === "skipped" ? <p className={styles.hint}>{t("scheduleWhySkipped")}</p> : null}
							{row.lastStatus === "missed" ? <p className={styles.hint}>{t("scheduleWhyMissed")}</p> : null}
							<footer className={styles.cardActions}>
								<Button
									data-hooty-schedule-edit={row.id}
									density="compact"
									hierarchy="tertiary"
									iconStart={<EditIcon />}
									onClick={() => onEdit(row)}
								>
									{t("scheduleEdit")}
								</Button>
								<Button
									data-hooty-schedule-run={row.id}
									density="compact"
									disabled={action.pending}
									hierarchy="tertiary"
									iconStart={<BoltIcon />}
									onClick={() => void action.run((ctx) => held.plain.runNow({ id: row.id }, ctx))}
								>
									{t("scheduleRunNow")}
								</Button>
								<Button
									data-hooty-schedule-history={row.id}
									density="compact"
									hierarchy="tertiary"
									iconStart={<HistoryIcon />}
									onClick={() => onRuns(row)}
								>
									{t("scheduleRuns")}
								</Button>
								<Button
									data-hooty-schedule-delete={row.id}
									density="compact"
									hierarchy="tertiary"
									iconStart={<DeleteIcon />}
									onClick={() => setDeleting(row)}
								>
									{t("scheduleDelete")}
								</Button>
							</footer>
						</article>
					);
				})
			)}
			<TeamList byPlace={byPlace} />
			{deleting === undefined || !rows.some((row) => row.id === deleting.id) ? null : (
				<ConfirmSheet
					act={t("scheduleDelete")}
					data={{ "data-hooty-schedule-confirm": deleting.id }}
					onClose={() => setDeleting(undefined)}
					onConfirm={async (ctx) => {
						await held.plain.remove({ id: deleting.id }, ctx);
					}}
					text={t("scheduleDeleteText")}
					title={t("scheduleDeleteTitle", deleting.name)}
				/>
			)}
		</div>
	);
}

/** 他人主动共享的任务只展示摘要，管理员也不能代替创建者启动或修改。 */
function TeamList({ byPlace }: { readonly byPlace: ReadonlyMap<WorkspaceId, SchedulePlace> }) {
	const { t } = useMessages(messages);
	const hold = useHeld(TeamSchedules, { screen: useScreenId() }, LIST);
	const [deleting, setDeleting] = useState<string>();
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (!held) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	const { list } = held.data;
	if (!list.rows.length) return null;

	const canManage = (task: TeamTask) => byPlace.get(task.place)?.admin === true;
	const removing = list.rows.find((row) => row.id === deleting && canManage(row));
	return (
		<>
			<RowHeading>{t("scheduleFromTeam")}</RowHeading>
			{action.error !== undefined ? <ErrorLine text={action.error} /> : null}
			{list.rows.map((row) => {
				const place = byPlace.get(row.place);
				if (!place) return null;
				return (
					<article key={row.id} className={styles.card} data-hooty-team-task={row.id}>
						<header className={styles.cardTitle}>
							<h3 className={styles.name}>{row.name}</h3>
							<span className={styles.hint}>
								{row.place === PI_WORKSPACE ? t("scheduleGlobal") : place.name}
							</span>
							<details className={styles.teamPrompt}>
								<summary>{t("schedulePrompt")}</summary>
								<p>{row.prompt}</p>
							</details>
						</header>
						<p className={styles.status}>
							<FrequencyText cron={row.cron} /> · {row.timezone} ·{" "}
							{!row.enabled
								? t("scheduleOff")
								: row.nextRunAt > 0
									? localTimeLabel(row.nextRunAt, row.timezone)
									: t("scheduleNever")}
						</p>
						{canManage(row) ? (
							<footer className={styles.cardActions}>
								{row.enabled ? (
									<Button
										hierarchy="tertiary"
										density="compact"
										data-hooty-team-pause={row.id}
										disabled={action.pending}
										onClick={() =>
											void action.run((ctx) => held.plain.pause({ id: row.id, place: row.place }, ctx))
										}
									>
										{t("schedulePause")}
									</Button>
								) : null}
								<Button
									hierarchy="tertiary"
									density="compact"
									iconStart={<DeleteIcon />}
									data-hooty-team-delete={row.id}
									disabled={action.pending}
									onClick={() => setDeleting(row.id)}
								>
									{t("scheduleDelete")}
								</Button>
							</footer>
						) : null}
					</article>
				);
			})}
			{list.moreAfter ? (
				<Button
					hierarchy="tertiary"
					disabled={action.pending}
					onClick={() => action.run((ctx) => held.plain.more(ctx))}
				>
					{t("scheduleMore")}
				</Button>
			) : null}
			{removing ? (
				<ConfirmSheet
					act={t("scheduleDelete")}
					onClose={() => setDeleting(undefined)}
					onConfirm={async (ctx) => {
						await held.plain.remove({ id: removing.id, place: removing.place }, ctx);
					}}
					text={t("scheduleDeleteText")}
					title={t("scheduleDeleteTitle", removing.name)}
				/>
			) : null}
		</>
	);
}

function ScheduleForm({ initial, onDone }: { readonly initial: Draft; readonly onDone: () => void }) {
	const { t } = useMessages(messages);
	const [opened] = useState(initial);
	const [draft, setDraft] = useState(initial);
	const formId = useId();
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	const hold = useHeld(Schedules, {}, PLACES);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable" || !held) return <RowNote>{t("scheduleNoAccess")}</RowNote>;
	const projects = held.data.places;
	const gone = !projects.some((project) => project.place === draft.place);
	const editable = !gone;
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((now) => ({ ...now, [key]: value }));
	const frequency: Frequency = draft.custom ? { kind: "custom", cron: draft.cron } : frequencyOf(draft.cron);
	const setFrequency = (next: Frequency) =>
		setDraft((now) => ({ ...now, cron: cronOf(next), custom: next.kind === "custom" }));
	const setHour = (hour: number) => {
		if (frequency.kind === "hourly" || frequency.kind === "custom") return;
		setFrequency({ ...frequency, hour });
	};
	const setMinute = (minute: number) => {
		if (frequency.kind === "custom") return;
		setFrequency({ ...frequency, minute });
	};
	const save = async () => {
		if (held === undefined || !editable || action.pending) return;
		const fields = {
			name: draft.name,
			prompt: draft.prompt,
			cron: draft.cron,
			timezone: draft.timezone,
			mode: draft.mode,
			place: draft.place,
			enabled: draft.enabled,
		};
		const { id } = opened;
		const result =
			id === undefined
				? await action.run((ctx) => held.plain.create({ ...fields, shared: draft.scope === "team" }, ctx))
				: await action.run((ctx) => held.plain.update(scheduleChange(id, opened, fields), ctx));
		if (result.kind === "done" && shown.current) onDone();
	};
	return (
		<form
			className={styles.form}
			data-hooty-schedule-form=""
			onSubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<label className={styles.field} htmlFor={`${formId}-name`}>
				<span className={styles.label}>{t("scheduleName")}</span>
				<Input
					data-hooty-schedule-field="name"
					id={`${formId}-name`}
					maxLength={NAME_MAX}
					onChange={(event) => set("name", event.target.value)}
					placeholder={t("scheduleNamePlaceholder")}
					value={draft.name}
				/>
			</label>
			<label className={styles.field} htmlFor={`${formId}-prompt`}>
				<span className={styles.label}>{t("schedulePrompt")}</span>
				<TextArea
					data-hooty-schedule-field="prompt"
					id={`${formId}-prompt`}
					maxLength={PROMPT_MAX}
					onValueChange={(value) => set("prompt", value)}
					placeholder={t("schedulePromptPlaceholder")}
					rows={5}
					value={draft.prompt}
				/>
				<span className={styles.hint}>{t("schedulePromptHint")}</span>
			</label>
			<div className={styles.field} data-hooty-schedule-when="">
				<span className={styles.label}>{t("scheduleWhen")}</span>
				<div className={styles.whenRow}>
					<select
						aria-label={t("scheduleFrequency")}
						className={styles.select}
						data-hooty-schedule-field="frequency"
						onChange={(event) => setFrequency(withKind(frequency, event.target.value as Frequency["kind"]))}
						value={frequency.kind}
					>
						<option value="hourly">{t("scheduleFreqHourly")}</option>
						<option value="daily">{t("scheduleFreqDaily")}</option>
						<option value="weekdays">{t("scheduleFreqWeekdays")}</option>
						<option value="weekly">{t("scheduleFreqWeekly")}</option>
						<option value="monthly">{t("scheduleFreqMonthly")}</option>
						<option value="custom">{t("scheduleFreqCustom")}</option>
					</select>
					{frequency.kind === "weekly" ? (
						<select
							aria-label={t("scheduleWeekday")}
							className={styles.select}
							data-hooty-schedule-field="weekday"
							onChange={(event) => {
								if (frequency.kind === "weekly")
									setFrequency({ ...frequency, weekday: Number(event.target.value) });
							}}
							value={frequency.weekday}
						>
							{WEEKDAY_ORDER.map((day) => (
								<option key={day} value={day}>
									{weekdayName(t, day)}
								</option>
							))}
						</select>
					) : null}
					{frequency.kind === "monthly" ? (
						<select
							aria-label={t("scheduleDayOfMonth")}
							className={styles.select}
							data-hooty-schedule-field="day"
							onChange={(event) => {
								if (frequency.kind === "monthly")
									setFrequency({ ...frequency, day: Number(event.target.value) });
							}}
							value={frequency.day}
						>
							{DAYS_OF_MONTH.map((day) => (
								<option key={day} value={day}>
									{day}
								</option>
							))}
						</select>
					) : null}
					{frequency.kind === "custom" ? (
						<Input
							aria-label={t("scheduleCron")}
							data-hooty-schedule-field="cron"
							maxLength={CRON_MAX}
							onChange={(event) => set("cron", event.target.value)}
							value={draft.cron}
						/>
					) : frequency.kind === "hourly" ? (
						<label className={styles.inlineField}>
							<span className={styles.hint}>{t("scheduleMinute")}</span>
							<select
								className={styles.select}
								data-hooty-schedule-field="minute"
								onChange={(event) => setMinute(Number(event.target.value))}
								value={frequency.minute}
							>
								{MINUTES.map((minute) => (
									<option key={minute} value={minute}>
										{minute}
									</option>
								))}
							</select>
						</label>
					) : (
						<label className={styles.inlineField}>
							<span className={styles.hint}>{t("scheduleTime")}</span>
							<span className={styles.time}>
								<select
									aria-label={t("scheduleHour")}
									className={styles.select}
									data-hooty-schedule-field="hour"
									onChange={(event) => setHour(Number(event.target.value))}
									value={frequency.hour}
								>
									{HOURS.map((hour) => (
										<option key={hour} value={hour}>
											{String(hour).padStart(2, "0")}
										</option>
									))}
								</select>
								<span aria-hidden="true">:</span>
								<select
									aria-label={t("scheduleMinute")}
									className={styles.select}
									data-hooty-schedule-field="minute"
									onChange={(event) => setMinute(Number(event.target.value))}
									value={frequency.minute}
								>
									{MINUTES.map((minute) => (
										<option key={minute} value={minute}>
											{String(minute).padStart(2, "0")}
										</option>
									))}
								</select>
							</span>
						</label>
					)}
				</div>
				{frequency.kind === "custom" ? (
					<span className={styles.hint}>{t("scheduleCronHint")}</span>
				) : (
					<span className={styles.hint} data-hooty-schedule-preview="">
						<FrequencyText cron={draft.cron} />
					</span>
				)}
			</div>
			<div className={styles.row}>
				<label className={styles.field} htmlFor={`${formId}-timezone`}>
					<span className={styles.label}>{t("scheduleTimezone")}</span>
					<Input
						data-hooty-schedule-field="timezone"
						id={`${formId}-timezone`}
						maxLength={TIMEZONE_MAX}
						onChange={(event) => set("timezone", event.target.value)}
						value={draft.timezone}
					/>
					<span className={styles.hint}>{t("scheduleTimezoneHint")}</span>
				</label>
				<label className={styles.field}>
					<span className={styles.label}>{t("scheduleWhere")}</span>
					<select
						className={styles.select}
						data-hooty-schedule-field="place"
						disabled={opened.id !== undefined && opened.scope === "team"}
						onChange={(event) => set("place", event.target.value as WorkspaceId)}
						value={draft.place}
					>
						{gone ? <option value={draft.place}>{t("schedulePlaceGone")}</option> : null}
						{projects.map((project) => (
							<option key={project.place} value={project.place}>
								{project.place === PI_WORKSPACE ? t("scheduleGlobal") : project.name}
							</option>
						))}
					</select>
					<span className={styles.hint}>
						{gone
							? t("scheduleAccessLost")
							: t(
									opened.id !== undefined && opened.scope === "team"
										? "scheduleFixedPlace"
										: "scheduleWhereHint",
								)}
					</span>
				</label>
			</div>
			<label className={styles.field}>
				<span className={styles.label}>{t("scheduleMode")}</span>
				<select
					className={styles.select}
					data-hooty-schedule-field="mode"
					onChange={(event) => set("mode", event.target.value as ScheduleMode)}
					value={draft.mode}
				>
					<option value="new">{t("scheduleModeNew")}</option>
					<option value="same">{t("scheduleModeSame")}</option>
				</select>
				<span className={styles.hint}>{t("scheduleModeHint")}</span>
			</label>
			{opened.id === undefined ? (
				<label className={styles.toggle} htmlFor={`${formId}-shared`}>
					<Switch.Root
						id={`${formId}-shared`}
						checked={draft.scope === "team"}
						data-hooty-schedule-field="shared"
						onCheckedChange={(on) => set("scope", on ? "team" : "personal")}
					>
						<Switch.Thumb />
					</Switch.Root>
					<span className={styles.toggleText}>
						<span className={styles.label}>{t("scheduleShare")}</span>
						<span className={styles.hint}>{t(scopeHint[draft.scope])}</span>
					</span>
				</label>
			) : (
				<RowNote>{t(scopeHint[opened.scope])}</RowNote>
			)}
			<label className={styles.toggle} htmlFor={`${formId}-enabled`}>
				<Switch.Root
					checked={draft.enabled}
					data-hooty-schedule-field="enabled"
					id={`${formId}-enabled`}
					onCheckedChange={(on) => set("enabled", on)}
				>
					<Switch.Thumb />
				</Switch.Root>
				<span className={styles.toggleText}>
					<span className={styles.label}>{t("scheduleEnabled")}</span>
					<span className={styles.hint}>{t("scheduleEnabledHint")}</span>
				</span>
			</label>
			{action.error !== undefined ? <ErrorLine text={action.error} /> : null}
			<div className={styles.formActions}>
				<Button data-hooty-schedule-cancel="" hierarchy="secondary" onClick={onDone} type="button">
					{t("scheduleCancel")}
				</Button>
				<Button
					data-hooty-schedule-submit=""
					disabled={!editable || action.pending}
					hierarchy="primary"
					pending={action.pending}
					type="submit"
				>
					{t(draft.id === undefined ? "scheduleCreate" : "scheduleSave")}
				</Button>
			</div>
		</form>
	);
}

function Runs({ row }: { readonly row: ScheduleView }) {
	const { t } = useMessages(messages);
	const hold = useHeld(ScheduleHistory, { schedule: row.id, screen: useScreenId() }, LIST);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const links = useLinks();
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <RowNote>{hold.why ?? t("scheduleNoAccess")}</RowNote>;
	const { list } = hold.held.data;
	return (
		<div className={styles.runs} data-hooty-schedule-runs={row.id}>
			{action.error !== undefined ? <ErrorLine text={action.error} /> : null}
			{list.rows.length === 0 ? (
				<RowNote>{t("scheduleRunsEmpty")}</RowNote>
			) : (
				<ul className={styles.runList}>
					{list.rows.map((entry) => (
						<li className={styles.run} data-hooty-schedule-run={entry.status} key={entry.scheduledFor}>
							<div className={styles.runHead}>
								<span className={styles.runStatus} data-status={entry.status}>
									{statusWord(t, entry.status)}
								</span>
								<span className={styles.runTime}>{localTimeLabel(entry.scheduledFor, row.timezone)}</span>
							</div>
							{entry.status === "skipped" ? <p className={styles.hint}>{t("scheduleWhySkipped")}</p> : null}
							{entry.status === "missed" ? <p className={styles.hint}>{t("scheduleWhyMissed")}</p> : null}
							{entry.error !== "" ? <p className={styles.errorText}>{entry.error}</p> : null}
							{entry.session !== "" ? (
								<a
									className={styles.sessionLink}
									href={links.href({ kind: "workspace", workspace: entry.session })}
								>
									{t("scheduleOpenSession")}
								</a>
							) : null}
						</li>
					))}
				</ul>
			)}
			{list.moreAfter ? (
				<Button
					data-hooty-schedule-more=""
					hierarchy="tertiary"
					disabled={action.pending}
					onClick={() => action.run((ctx) => hold.held.plain.more(ctx))}
				>
					{t("scheduleMore")}
				</Button>
			) : null}
		</div>
	);
}
