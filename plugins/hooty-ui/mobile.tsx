// 手机专用首页，只从指定的应用地址进入。会话、审批和文件仍由主机的原视图打开。
import { Button, IconButton, Input, SegmentedControl } from "@earendil-works/elanor-react";
import {
	epochNow,
	type FacetSelf,
	type KindName,
	PI_WORKSPACE,
	type SelectionRow,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ActionRow,
	AppsIcon,
	ArchiveIcon,
	appView,
	CalendarMonthIcon,
	ChatBubbleIcon,
	ChevronRightIcon,
	CloseIcon,
	CloseSmallIcon,
	CloudIcon,
	CloudOffIcon,
	ComputerIcon,
	DescriptionIcon,
	EditIcon,
	EditSquareIcon,
	ErrorIcon,
	ErrorLine,
	FolderIcon,
	FolderOpenIcon,
	homePath,
	InboxIcon,
	MoreHorizIcon,
	NeurologyIcon,
	PageConnection,
	PersonIcon,
	PlugConnectIcon,
	PolicyIcon,
	plugin,
	RowList,
	RowNote,
	RowSheet,
	SearchIcon,
	SettingsIcon,
	SmartToyIcon,
	TerminalIcon,
	UnarchiveIcon,
	useAction,
	useArchived,
	useLinkHref,
	useLinks,
	useMe,
	useMessages,
	useNames,
	usePageSlot,
	useRegistry,
	useSelection,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute, PersonInitial, Theme, useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { markOf, reasonOf, SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MobileBots, MobileGroups } from "./bot-library.tsx";
import { messages } from "./messages.ts";
import styles from "./mobile.module.css";
import { Inbox } from "./mobile-inbox.tsx";
import { badgeText, matching, sessionDetail, sessionSubtitle, timeOptions } from "./mobile-list.ts";
import { type Shortcut, WorkPanel } from "./mobile-work.tsx";
import { hooty, MobileApp } from "./plugin.ts";
import { RecentSessions } from "./recent-sessions.ts";
import { useSchedulesState } from "./schedule.tsx";
import { type Asking, AskingReader, useWaiting } from "./waiting.tsx";

const NO_READ = [] as const;
const INFO = ["info"] as const;
const CHILDREN = ["children", "info"] as const;
const SelectedWork = plugin(hooty.name).pageSlot<Shortcut | undefined>("mobile-work", { initial: undefined });
const SessionQuery = plugin(hooty.name).pageSlot<string | null>("mobile-session-query", { initial: null });
const WorkQuery = plugin(hooty.name).pageSlot<string | null>("mobile-work-query", { initial: null });
const TABS = [
	["mobileSessions", ChatBubbleIcon],
	["mobileWork", AppsIcon],
	["mobileInbox", InboxIcon],
	["mobileMe", PersonIcon],
] as const;
type Tab = (typeof TABS)[number][0];
const Selected = plugin(hooty.name).pageSlot<Tab>("mobile-tab", { initial: "mobileSessions" });
const filters = ["mobileAll", "projects", "mobileGroups", "mobileBots", "mobileArchive"] as const;
type Filter = (typeof filters)[number];
const SelectedFilter = plugin(hooty.name).pageSlot<Filter>("mobile-filter", { initial: "mobileAll" });
const THEMES = [
	["system", "mobileThemeSystem"],
	["light", "mobileThemeLight"],
	["dark", "mobileThemeDark"],
] as const;

export function registerMobile(self: FacetSelf) {
	appView(self, {
		id: MobileApp,
		title: messages.message("mobileTitle"),
		icon: ChatBubbleIcon,
		component: Mobile,
		listed: false,
		chrome: "app",
	});
}

function Mobile() {
	useChrome(false);
	const { t } = useMessages(messages);
	const [tab, select] = usePageSlot(Selected);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const waiting = useWaiting();
	const asking = waiting?.kind === "ready" ? waiting.rows : undefined;
	const count = asking?.length ?? 0;
	const bodyRef = useRef<HTMLDivElement>(null);
	const scrollByTab = useRef<Partial<Record<Tab, number>>>({});
	const switchTab = (next: Tab) => {
		if (next === tab) {
			bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
			return;
		}
		if (bodyRef.current) scrollByTab.current[tab] = bodyRef.current.scrollTop;
		select(next);
	};
	useLayoutEffect(() => {
		const el = bodyRef.current;
		if (el) el.scrollTop = scrollByTab.current[tab] ?? 0;
	}, [tab]);
	return (
		<div className={styles.page} data-hooty-mobile="">
			<AskingReader />
			<div className={styles.body} ref={bodyRef}>
				{!connected ? (
					<output className={styles.offline}>
						<CloudOffIcon />
						<span>{t("mobileReconnect")}</span>
					</output>
				) : null}
				{tab === "mobileSessions" ? <Home asking={asking} /> : null}
				{tab === "mobileWork" ? <Projects /> : null}
				{tab === "mobileInbox" ? <Inbox waiting={waiting} /> : null}
				{tab === "mobileMe" ? <Account /> : null}
			</div>
			<nav aria-label={t("mobileTitle")} className={styles.tabs}>
				{TABS.map(([id, Icon]) => (
					<button
						aria-current={tab === id ? "page" : undefined}
						data-hooty-mobile-tab={id}
						key={id}
						type="button"
						onClick={() => switchTab(id)}
					>
						<Icon />
						<span>{t(id)}</span>
						{id === "mobileInbox" && count > 0 ? (
							<span className={styles.badge} data-hooty-mobile-badge="">
								{badgeText(count)}
							</span>
						) : null}
					</button>
				))}
			</nav>
		</div>
	);
}

type Pending = { readonly asking: readonly Asking[] | undefined };

function Home({ asking }: Pending) {
	const { t } = useMessages(messages);
	const names = useNames();
	const root = useWorkspace(PI_WORKSPACE, CHILDREN);
	if (root.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (root.kind === "failed") return <ErrorLine text={root.error} />;
	if (root.kind === "unavailable") return <RowNote>{root.why ?? t("mobileNoAccess")}</RowNote>;
	if (!root.held.data.info.present) return <RowNote>{t("mobileNoAccess")}</RowNote>;
	const projectNames = new Map<WorkspaceId, string>();
	for (const child of root.held.data.children.rows) {
		if (child.kind === Project.name && child.presence.kind === "present") {
			projectNames.set(child.workspace, names.place(child.kind, child.name));
		}
	}
	return <Sessions asking={asking} projectNames={projectNames} workspace={root.held.data.info.workspace} />;
}

function SearchHeader({
	title,
	label,
	query,
	search,
	children,
}: {
	readonly title: ReactNode;
	readonly label: string;
	readonly query: string | null;
	readonly search?: (query: string | null) => void;
	readonly children?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const inputRef = useRef<HTMLInputElement>(null);
	const open = search !== undefined && query !== null;
	useEffect(() => {
		if (open) inputRef.current?.focus();
	}, [open]);
	return (
		<>
			<header className={styles.header}>
				{title}
				{search && (
					<IconButton
						aria-label={label}
						aria-expanded={open}
						data-hooty-mobile-search=""
						onClick={() => search(open ? null : "")}
					>
						{open ? <CloseIcon /> : <SearchIcon />}
					</IconButton>
				)}
				{children}
			</header>
			{open ? (
				<div className={styles.searchBox}>
					<SearchIcon aria-hidden="true" />
					<Input
						ref={inputRef}
						aria-label={label}
						data-hooty-mobile-query=""
						onChange={(event) => search(event.target.value)}
						placeholder={label}
						value={query}
					/>
					{query.length > 0 ? (
						<IconButton
							aria-label={t("mobileClearSearch")}
							data-hooty-mobile-clear=""
							onClick={() => {
								search("");
								inputRef.current?.focus();
							}}
						>
							<CloseSmallIcon />
						</IconButton>
					) : null}
				</div>
			) : null}
		</>
	);
}

function Sessions({
	asking,
	projectNames,
	workspace,
}: Pending & { readonly projectNames: ReadonlyMap<WorkspaceId, string>; readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const [query, search] = usePageSlot(SessionQuery);
	const requests = asking ?? [];
	const first = requests[0];
	const [, select] = usePageSlot(Selected);
	const [filter, change] = usePageSlot(SelectedFilter);
	return (
		<>
			<SearchHeader
				title={<h1 aria-label={t("home")} className={styles.wordmark} />}
				label={t("mobileSearch")}
				query={query}
				search={filter === "mobileGroups" || filter === "mobileBots" ? undefined : search}
			>
				<a
					className={styles.new}
					href={href(homePath(["~new", workspace], CodingApp))}
					aria-label={t("mobileNew")}
					data-hooty-mobile-new=""
				>
					<EditSquareIcon />
				</a>
			</SearchHeader>
			{first !== undefined ? (
				<button
					type="button"
					className={styles.notice}
					data-hooty-mobile-pending=""
					onClick={() => select("mobileInbox")}
				>
					<span className={styles.glyph} data-tone="warn">
						<PolicyIcon />
					</span>
					<span className={styles.copy}>
						<strong>{t("mobileWaiting", requests.length)}</strong>
						<small>{first.what}</small>
					</span>
					<ChevronRightIcon />
				</button>
			) : null}
			<SegmentedControl.Root<Filter>
				className={styles.segment}
				aria-label={t("mobileSessions")}
				value={[filter]}
				onValueChange={([next]) => {
					if (next !== undefined) {
						search(null);
						change(next);
					}
				}}
			>
				{filters.map((key) => (
					<SegmentedControl.Item key={key} value={key} data-hooty-filter={key}>
						{t(key)}
					</SegmentedControl.Item>
				))}
			</SegmentedControl.Root>
			{filter === "mobileGroups" ? (
				<MobileGroups />
			) : filter === "mobileBots" ? (
				<MobileBots />
			) : filter === "mobileArchive" ? (
				<Archived workspace={workspace} query={query ?? ""} />
			) : (
				<>
					<h2>{t("mobileRecent")}</h2>
					<Recent
						query={query ?? ""}
						workspace={workspace}
						projectNames={projectNames}
						requests={requests}
						filter={filter}
					/>
				</>
			)}
		</>
	);
}

function Recent({
	query,
	workspace,
	projectNames,
	requests,
	filter,
}: {
	readonly query: string;
	readonly workspace: WorkspaceId;
	readonly projectNames: ReadonlyMap<WorkspaceId, string>;
	readonly requests: readonly Asking[];
	readonly filter: "mobileAll" | "projects";
}) {
	const { t } = useMessages(messages);
	const rows = useSelection(RecentSessions, { workspace, screen: hooty.id("mobile-recent") });
	const action = useAction();
	if (rows.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (rows.kind === "failed") return <ErrorLine text={rows.error} />;
	if (rows.kind === "unavailable") return <RowNote>{rows.why ?? t("mobileNoAccess")}</RowNote>;
	const visible = matching(
		filter === "projects" ? rows.rows.filter((row) => row.parent !== workspace) : rows.rows,
		query,
	);
	const waiting = new Map(requests.map(({ session, what }) => [session, what]));
	return (
		<>
			{visible.length > 0 ? (
				<div className={styles.card}>
					{visible.map((row) => (
						<Session
							key={row.row}
							row={row}
							projectName={projectNames.get(row.parent)}
							question={waiting.get(row.row)}
						/>
					))}
				</div>
			) : (
				<RowNote>{t(rows.rows.length === 0 ? "mobileEmpty" : "mobileNoMatches")}</RowNote>
			)}
			{rows.moreAfter ? (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run((ctx) => rows.more(ctx))}>
					{t("more")}
				</Button>
			) : null}
			<ErrorLine text={action.error} />
		</>
	);
}

function Session({
	row,
	projectName,
	question,
}: {
	readonly row: SelectionRow<WorkspaceId>;
	readonly projectName: string | undefined;
	readonly question: string | undefined;
}) {
	const { t, locale } = useMessages(messages);
	const links = useLinks();
	const [menuOpen, setMenuOpen] = useState(false);
	const status = markOf(row);
	const at = new Date(row.touchedAt);
	const detail = question ?? sessionSubtitle(projectName, t(sessionDetail(status, row.summary)));
	const tone =
		question !== undefined
			? "warn"
			: status === "failed"
				? "danger"
				: status === "working"
					? "info"
					: projectName !== undefined
						? "success"
						: "info";
	const Glyph = question !== undefined ? PolicyIcon : status === "failed" ? ErrorIcon : ChatBubbleIcon;
	return (
		<>
			<div className={styles.session}>
				<a
					className={styles.row}
					data-hooty-mobile-session=""
					href={links.href({ kind: "workspace", workspace: row.row }, { kind: "app", app: CodingApp })}
				>
					<span className={styles.glyph} data-tone={tone} data-working={status === "working" ? "" : undefined}>
						<Glyph />
					</span>
					<span className={styles.copy}>
						<strong>{row.name || t("mobileNew")}</strong>
						<small>{detail}</small>
					</span>
					<span className={styles.meta}>
						<time dateTime={at.toISOString()}>
							{at.toLocaleString(locale, timeOptions(at, new Date(epochNow())))}
						</time>
						<SessionMark reason={reasonOf(row)} status={status} />
					</span>
				</a>
				<IconButton
					aria-label={`${t("mobileChatActions")} · ${row.name || t("mobileNew")}`}
					data-hooty-mobile-actions=""
					onClick={() => setMenuOpen(true)}
				>
					<MoreHorizIcon />
				</IconButton>
			</div>
			{menuOpen ? <SessionSheet detail={detail} onClose={() => setMenuOpen(false)} row={row} /> : null}
		</>
	);
}

// 仅在打开底部操作抽屉时按需读取重命名和归档权限，列表渲染时不逐行请求。
function SessionSheet({
	row,
	detail,
	onClose,
}: {
	readonly row: SelectionRow<WorkspaceId>;
	readonly detail: string;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const own = useWorkspace(row.row, NO_READ);
	const parent = useWorkspace(row.parent, NO_READ);
	const renameTick = own.kind === "ready" ? own.held.can.rename : undefined;
	const moveTick = parent.kind === "ready" ? parent.held.can.move : undefined;
	const archive = useAction(moveTick);
	const loading = own.kind === "loading" || parent.kind === "loading";
	const error =
		archive.error ?? (parent.kind === "failed" ? parent.error : own.kind === "failed" ? own.error : undefined);
	return (
		<RowSheet
			Icon={ChatBubbleIcon}
			data={{ "data-hooty-mobile-sheet": "" }}
			line={detail}
			onClose={onClose}
			onRename={
				renameTick
					? async (name, ctx) => {
							await renameTick.setName({ name }, ctx);
						}
					: undefined
			}
			title={row.name || t("mobileNew")}
		>
			{({ close, rename }) => (
				<>
					{loading && !renameTick && !moveTick ? <RowNote>{t("mobileLoading")}</RowNote> : null}
					{renameTick || moveTick ? (
						<RowList>
							{renameTick ? (
								<ActionRow
									data={{ "data-hooty-mobile-rename": "" }}
									Icon={EditIcon}
									label={t("mobileRenameChat")}
									onChoose={rename}
								/>
							) : null}
							{moveTick ? (
								<ActionRow
									data={{ "data-hooty-mobile-move": "archive" }}
									disabled={archive.pending}
									Icon={ArchiveIcon}
									label={t("mobileArchiveChat")}
									onChoose={async () => {
										const result = await archive.run((ctx) =>
											moveTick.archiveWorkspace({ workspace: row.row, archived: true }, ctx),
										);
										if (result.kind === "done") close();
									}}
								/>
							) : null}
						</RowList>
					) : null}
					{!loading && !renameTick && !moveTick && !error ? <RowNote>{t("mobileNoAccess")}</RowNote> : null}
					<ErrorLine text={error} />
				</>
			)}
		</RowSheet>
	);
}

function Archived({ workspace, query }: { workspace: WorkspaceId; query: string }) {
	const { t } = useMessages(messages);
	const rows = useArchived(workspace, { screen: hooty.id("mobile-archive") });
	const action = useAction();
	if (rows.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (rows.kind === "failed") return <ErrorLine text={rows.error} />;
	if (rows.kind === "unavailable") return <RowNote>{rows.why ?? t("mobileNoAccess")}</RowNote>;
	const visible = matching(
		rows.rows.filter((row) => row.kind === SessionWorkspace.name),
		query,
	);
	return (
		<>
			{visible.length > 0 ? (
				<div className={styles.card}>
					{visible.map((row) => (
						<div key={row.workspace} className={styles.row} data-hooty-mobile-archived="">
							<span className={styles.glyph} data-tone="soft">
								<ArchiveIcon />
							</span>
							<strong>{row.name || t("mobileNew")}</strong>
							<RestoreAction parent={row.parent} workspace={row.workspace} />
						</div>
					))}
				</div>
			) : (
				<RowNote>{t(query || rows.moreAfter ? "mobileNoMatches" : "mobileArchiveEmpty")}</RowNote>
			)}
			{rows.moreAfter && (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run(rows.more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

// 仅在归档视图读取上级工作区的恢复权限，不订阅多余信息。
function RestoreAction({ parent, workspace }: { parent: WorkspaceId; workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const place = useWorkspace(parent, NO_READ);
	const held = place.kind === "ready" ? place.held : undefined;
	const { run, pending, error } = useAction(held);
	if (place.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (place.kind === "failed") return <ErrorLine text={place.error} />;
	const move = held?.can.move;
	if (!move) return <RowNote>{t("mobileNoAccess")}</RowNote>;
	return (
		<>
			<Button
				hierarchy="secondary"
				density="compact"
				iconStart={<UnarchiveIcon />}
				pending={pending}
				data-hooty-mobile-move="restore"
				onClick={() => run((ctx) => move.archiveWorkspace({ workspace, archived: false }, ctx))}
			>
				{t("restore")}
			</Button>
			<ErrorLine text={error} />
		</>
	);
}

function Projects() {
	const { t } = useMessages(messages);
	const root = useWorkspace(PI_WORKSPACE, CHILDREN);
	if (root.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (root.kind === "failed") return <ErrorLine text={root.error} />;
	if (root.kind === "unavailable") return <RowNote>{root.why ?? t("mobileNoAccess")}</RowNote>;
	if (!root.held.data.info.present) return <RowNote>{t("mobileNoAccess")}</RowNote>;
	return <ProjectsContent childrenRows={root.held.data.children.rows} workspace={root.held.data.info.workspace} />;
}

function ProjectsContent({
	childrenRows,
	workspace,
}: {
	readonly childrenRows: readonly {
		readonly workspace: WorkspaceId;
		readonly name: string;
		readonly kind: KindName;
		readonly presence: { readonly kind: string };
	}[];
	readonly workspace: WorkspaceId;
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const me = useMe();
	const schedules = useSchedulesState(workspace);
	const [shortcut, choose] = usePageSlot(SelectedWork);
	const [query, search] = usePageSlot(WorkQuery);
	const modal = useModalRouteHref();
	const links = useLinks();
	const href = useLinkHref();
	const recent = useSelection(RecentSessions, { workspace, screen: hooty.id("mobile-recent") });
	const projects = childrenRows.filter((row) => row.kind === Project.name && row.presence.kind === "present");
	const chatCounts = new Map<WorkspaceId, number>();
	if (recent.kind === "ready") {
		for (const row of recent.rows) chatCounts.set(row.parent, (chatCounts.get(row.parent) ?? 0) + 1);
	}
	const visible = matching(projects, query ?? "");
	const panel = (name: Shortcut, tone: "info" | "warn" | "soft", icon: ReactNode) => (
		<button
			type="button"
			className={styles.tile}
			aria-pressed={shortcut === name}
			data-hooty-work={name}
			onClick={() => {
				search(null);
				choose(shortcut === name ? undefined : name);
			}}
		>
			<span className={styles.tileIcon} data-tone={tone}>
				{icon}
			</span>
			<span>{t(name)}</span>
		</button>
	);
	return (
		<>
			<SearchHeader
				title={<h1>{t("mobileWork")}</h1>}
				label={t(
					shortcut === undefined
						? "mobileProjectSearch"
						: shortcut === "mobileResults"
							? "mobileResultSearch"
							: "mobileSearch",
				)}
				query={query}
				search={search}
			>
				{me?.kind === "person" && me.owner && (
					<a
						className={styles.settings}
						aria-label={t("projectSettings")}
						href={modal(MeModalRoute, meRoute.format({ kind: "section", name: "projects" }))}
					>
						<SettingsIcon />
					</a>
				)}
			</SearchHeader>
			<div className={styles.shortcuts}>
				{panel("mobileFiles", "info", <FolderOpenIcon />)}
				{panel("mobileResults", "warn", <DescriptionIcon />)}
				{schedules.kind === "ready" ? (
					<a
						className={styles.tile}
						data-hooty-mobile-schedules=""
						href={links.href(schedules.target, { kind: "app", app: CodingApp })}
					>
						<span className={styles.tileIcon} data-tone="success">
							<CalendarMonthIcon />
						</span>
						<span>{t("schedules")}</span>
					</a>
				) : schedules.kind === "failed" ? (
					<ErrorLine text={schedules.error} />
				) : schedules.kind === "loading" ? (
					<span aria-disabled="true" className={`${styles.tile} ${styles.tilePending}`}>
						<span className={styles.tileIcon} data-tone="success">
							<CalendarMonthIcon />
						</span>
						<span>{t("schedules")}</span>
					</span>
				) : null}
				{panel("mobileTools", "soft", <TerminalIcon />)}
			</div>
			{shortcut !== undefined ? (
				<WorkPanel
					key={shortcut}
					workspace={workspace}
					shortcut={shortcut}
					query={query ?? ""}
					onBack={() => {
						search(null);
						choose(undefined);
					}}
				/>
			) : (
				<>
					<h2>{t("projects")}</h2>
					{visible.length === 0 ? (
						<RowNote>{t(projects.length === 0 ? "mobileNoWork" : "mobileNoProjects")}</RowNote>
					) : (
						<div className={styles.card}>
							{visible.map(({ workspace: projectId, name, kind }) => {
								const count = chatCounts.get(projectId) ?? 0;
								return (
									<div className={styles.project} key={projectId}>
										<a
											className={styles.row}
											data-hooty-mobile-project=""
											href={links.href(
												{ kind: "workspace", workspace: projectId },
												{ kind: "app", app: CodingApp },
											)}
										>
											<span className={styles.glyph} data-tone="warn">
												<FolderIcon />
											</span>
											<span className={styles.copy}>
												<strong>{names.place(kind, name)}</strong>
												<small>
													{count > 0 ? t("mobileProjectChats", count) : t("mobileProjectFolder")}
												</small>
											</span>
										</a>
										<a
											className={styles.projectNew}
											href={href(homePath(["~new", projectId], CodingApp))}
											aria-label={t("mobileInProject")}
										>
											<EditSquareIcon />
										</a>
									</div>
								);
							})}
						</div>
					)}
				</>
			)}
		</>
	);
}

function ThisComputerRow({ workspace }: { readonly workspace: WorkspaceId | undefined }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const links = useLinks();
	const devices = useThings(workspace ?? PI_WORKSPACE, { kind: ThisDevice });
	const device = workspace !== undefined && devices.kind === "ready" ? devices.rows[0] : undefined;
	if (workspace === undefined || devices.kind === "loading")
		return (
			<div aria-busy="true" className={styles.row} data-hooty-mobile-device-loading="">
				<span className={styles.glyph} data-tone="info">
					<ComputerIcon />
				</span>
				<span className={styles.copy}>
					<strong>{t("mobileThisComputer")}</strong>
					<small>{t("mobileLoading")}</small>
				</span>
			</div>
		);
	if (!device) return null;
	return (
		<a
			className={styles.row}
			data-hooty-mobile-device=""
			href={links.href({ kind: "thing", workspace, thing: device.thing }, { kind: "settings" })}
		>
			<span className={styles.glyph} data-tone="info">
				<ComputerIcon />
			</span>
			<span className={styles.copy}>
				<strong>{names.thing(ThisDevice.name, device.name)}</strong>
				<small>{t("mobileThisComputer")}</small>
			</span>
			<ChevronRightIcon />
		</a>
	);
}

function Account() {
	const { t } = useMessages(messages);
	const me = useMe();
	const modal = useModalRouteHref();
	const root = useWorkspace(PI_WORKSPACE, INFO);
	const pi = root.kind === "ready" && root.held.data.info.present ? root.held.data.info.workspace : undefined;
	const [theme, setTheme] = usePreference(Theme);
	const themeAction = useAction();
	const showConnections = (me?.kind === "person" && me.owner) || root.kind === "loading" || pi !== undefined;
	return (
		<>
			<h1>{t("mobileMe")}</h1>
			{me?.kind === "person" ? (
				<a
					className={styles.row}
					data-hooty-mobile-person=""
					href={modal(MeModalRoute, meRoute.format({ kind: "profile" }))}
				>
					<PersonInitial name={me.name} size="medium" />
					<span className={styles.copy}>
						<strong>{me.name}</strong>
						<small>{t("mobileProfileEdit")}</small>
					</span>
					<ChevronRightIcon />
				</a>
			) : null}
			{showConnections ? (
				<>
					<h2>{t("mobileConnections")}</h2>
					<div className={styles.card}>
						{root.kind === "loading" || pi !== undefined ? <ThisComputerRow workspace={pi} /> : null}
						{me?.kind === "person" && me.owner ? (
							<a
								className={styles.row}
								data-hooty-mobile-section="cloud"
								href={modal(MeModalRoute, meRoute.format({ kind: "section", name: "cloud" }))}
							>
								<span className={styles.glyph} data-tone="success">
									<CloudIcon />
								</span>
								<strong>{t("cloud")}</strong>
								<ChevronRightIcon />
							</a>
						) : null}
					</div>
				</>
			) : null}
			<h2>{t("mobilePreferences")}</h2>
			<SegmentedControl.Root<typeof theme>
				className={`${styles.segment} ${styles.themeSegment}`}
				aria-label={t("mobileAppearance")}
				data-hooty-mobile-theme=""
				value={[theme]}
				onValueChange={([next]) => {
					if (next !== undefined && next !== theme) {
						void themeAction.overlap((ctx) => setTheme(next, ctx));
					}
				}}
			>
				{THEMES.map(([value, key]) => (
					<SegmentedControl.Item key={value} value={value} data-hooty-theme-choice={value}>
						{t(key)}
					</SegmentedControl.Item>
				))}
			</SegmentedControl.Root>
			<ErrorLine text={themeAction.error} />
			<div className={styles.card}>
				<a
					className={styles.row}
					data-hooty-mobile-section="bots"
					href={modal(MeModalRoute, meRoute.format({ kind: "section", name: "bots" }))}
				>
					<span className={styles.glyph} data-tone="warn">
						<SmartToyIcon />
					</span>
					<strong>{t("botSettings")}</strong>
					<ChevronRightIcon />
				</a>
				{me?.kind === "person" && me.owner
					? (
							[
								["models", "models", NeurologyIcon, "info"],
								["external-tools", "externalTools", PlugConnectIcon, "soft"],
							] as const
						).map(([section, key, Icon, tone]) => (
							<a
								key={key}
								className={styles.row}
								data-hooty-mobile-section={section}
								href={modal(MeModalRoute, meRoute.format({ kind: "section", name: section }))}
							>
								<span className={styles.glyph} data-tone={tone}>
									<Icon />
								</span>
								<strong>{t(key)}</strong>
								<ChevronRightIcon />
							</a>
						))
					: null}
				<a className={styles.row} data-hooty-mobile-settings="" href={modal(MeModalRoute)}>
					<span className={styles.glyph} data-tone="soft">
						<SettingsIcon />
					</span>
					<strong>{t("settings")}</strong>
					<ChevronRightIcon />
				</a>
			</div>
		</>
	);
}
