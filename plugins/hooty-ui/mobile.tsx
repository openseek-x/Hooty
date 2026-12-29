// 手机专用首页，只从指定的应用地址进入。会话、审批和文件仍由主机的原视图打开。
import { Button, IconButton, Input, SegmentedControl } from "@earendil-works/elanor-react";
import {
	epochNow,
	type FacetSelf,
	PI_WORKSPACE,
	type SelectionRow,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AppsIcon,
	ArchiveIcon,
	appView,
	CalendarMonthIcon,
	ChatBubbleIcon,
	ChevronRightIcon,
	CloseIcon,
	CloudIcon,
	DescriptionIcon,
	EditSquareIcon,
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
	RowNote,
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
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute, PersonInitial, useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { markOf, reasonOf, SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useState } from "react";
import { BotSettings, MobileGroups } from "./bot-library.tsx";
import { messages } from "./messages.ts";
import styles from "./mobile.module.css";
import { Inbox } from "./mobile-inbox.tsx";
import { matching, sessionDetail, timeOptions } from "./mobile-list.ts";
import { type Shortcut, WorkPanel } from "./mobile-work.tsx";
import { hooty, MobileApp } from "./plugin.ts";
import { RecentSessions } from "./recent-sessions.ts";
import { useSchedulesTarget } from "./schedule.tsx";
import { type Asking, AskingReader, useWaiting } from "./waiting.tsx";

const INFO = ["info"] as const;
const CHILDREN = ["children", "info"] as const;
const SelectedWork = plugin(hooty.name).pageSlot<Shortcut | undefined>("mobile-work", { initial: undefined });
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
	return (
		<div className={styles.page} data-hooty-mobile="">
			<AskingReader />
			<div className={styles.body} key={tab}>
				{!connected ? <RowNote>{t("mobileReconnect")}</RowNote> : null}
				{tab === "mobileSessions" ? <Home asking={asking} /> : null}
				{tab === "mobileWork" ? <Projects /> : null}
				{tab === "mobileInbox" && connected ? <Inbox waiting={waiting} /> : null}
				{tab === "mobileMe" ? <Account /> : null}
			</div>
			<nav aria-label={t("mobileTitle")} className={styles.tabs}>
				{TABS.map(([id, Icon]) => (
					<button
						aria-current={tab === id ? "page" : undefined}
						data-hooty-mobile-tab={id}
						key={id}
						type="button"
						onClick={() => select(id)}
					>
						<Icon />
						{t(id)}
						{id === "mobileInbox" && count > 0 ? <span className={styles.badge}>{count}</span> : null}
					</button>
				))}
			</nav>
		</div>
	);
}

type Pending = { readonly asking: readonly Asking[] | undefined };

function Home({ asking }: Pending) {
	const { t } = useMessages(messages);
	const root = useWorkspace(PI_WORKSPACE, INFO);
	if (root.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (root.kind === "failed") return <ErrorLine text={root.error} />;
	if (root.kind === "unavailable") return <RowNote>{root.why ?? t("mobileNoAccess")}</RowNote>;
	if (!root.held.data.info.present) return <RowNote>{t("mobileNoAccess")}</RowNote>;
	return <Sessions asking={asking} workspace={root.held.data.info.workspace} />;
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
	readonly query: string | undefined;
	readonly search?: (query: string | undefined) => void;
	readonly children?: ReactNode;
}) {
	return (
		<>
			<header className={styles.header}>
				{title}
				{search && (
					<IconButton
						aria-label={label}
						aria-expanded={query !== undefined}
						data-hooty-mobile-search=""
						onClick={() => search(query === undefined ? "" : undefined)}
					>
						{query === undefined ? <SearchIcon /> : <CloseIcon />}
					</IconButton>
				)}
				{children}
			</header>
			{search && query !== undefined ? (
				<Input
					aria-label={label}
					data-hooty-mobile-query=""
					onChange={(event) => search(event.target.value)}
					placeholder={label}
					value={query}
				/>
			) : null}
		</>
	);
}

function Sessions({ asking, workspace }: Pending & { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const [query, search] = useState<string>();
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
					<span className={styles.glyph}>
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
						search(undefined);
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
				<BotSettings />
			) : filter === "mobileArchive" ? (
				<Archived workspace={workspace} query={query ?? ""} />
			) : (
				<>
					<h2>{t("mobileRecent")}</h2>
					<Recent query={query ?? ""} workspace={workspace} requests={requests} filter={filter} />
				</>
			)}
		</>
	);
}

function Recent({
	query,
	workspace,
	requests,
	filter,
}: {
	readonly query: string;
	readonly workspace: WorkspaceId;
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
			{visible.map((row) => (
				<Session key={row.row} row={row} question={waiting.get(row.row)} />
			))}
			{visible.length === 0 ? (
				<RowNote>{t(rows.rows.length === 0 ? "mobileEmpty" : "mobileNoMatches")}</RowNote>
			) : null}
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
	question,
}: {
	readonly row: SelectionRow<WorkspaceId>;
	readonly question: string | undefined;
}) {
	const { t, locale } = useMessages(messages);
	const links = useLinks();
	const [expanded, expand] = useState(false);
	const status = markOf(row);
	const at = new Date(row.touchedAt);
	const detail = question ?? t(sessionDetail(status, row.summary));
	return (
		<>
			<div className={styles.session}>
				<a
					className={styles.row}
					data-hooty-mobile-session=""
					href={links.href({ kind: "workspace", workspace: row.row }, { kind: "app", app: CodingApp })}
				>
					<span className={styles.glyph}>
						<ChatBubbleIcon />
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
					aria-label={`${t("mobileArchiveChat")} · ${row.name}`}
					aria-expanded={expanded}
					data-hooty-mobile-actions=""
					onClick={() => expand(!expanded)}
				>
					<MoreHorizIcon />
				</IconButton>
			</div>
			{expanded && <ArchiveAction parent={row.parent} workspace={row.row} action="archive" />}
		</>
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
			{visible.map((row) => (
				<div key={row.workspace} className={styles.row} data-hooty-mobile-archived="">
					<span className={styles.glyph}>
						<ArchiveIcon />
					</span>
					<strong>{row.name || t("mobileNew")}</strong>
					<ArchiveAction parent={row.parent} workspace={row.workspace} action="restore" />
				</div>
			))}
			{!visible.length && <RowNote>{t(query || rows.moreAfter ? "mobileNoMatches" : "mobileArchiveEmpty")}</RowNote>}
			{rows.moreAfter && (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run(rows.more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

// 只在展开操作或查看归档时读取上级工作区的移动权限，普通会话列表不逐行请求。
function ArchiveAction({
	parent,
	workspace,
	action,
}: {
	parent: WorkspaceId;
	workspace: WorkspaceId;
	action: "archive" | "restore";
}) {
	const { t } = useMessages(messages);
	const place = useWorkspace(parent, INFO);
	const held = place.kind === "ready" ? place.held : undefined;
	const { run, pending, error } = useAction(held);
	if (place.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (place.kind === "failed") return <ErrorLine text={place.error} />;
	const move = held?.can.move;
	if (!move) return <RowNote>{t("mobileNoAccess")}</RowNote>;
	const archived = action === "archive";
	return (
		<>
			<Button
				hierarchy="secondary"
				iconStart={archived ? <ArchiveIcon /> : <UnarchiveIcon />}
				pending={pending}
				data-hooty-mobile-move={action}
				onClick={() => run((ctx) => move.archiveWorkspace({ workspace, archived }, ctx))}
			>
				{t(archived ? "mobileArchiveChat" : "restore")}
			</Button>
			<ErrorLine text={error} />
		</>
	);
}

function Projects() {
	const { t } = useMessages(messages);
	const names = useNames();
	const root = useWorkspace(PI_WORKSPACE, CHILDREN);
	const me = useMe();
	const schedules = useSchedulesTarget();
	const [shortcut, choose] = usePageSlot(SelectedWork);
	const [query, search] = useState<string>();
	const modal = useModalRouteHref();
	const links = useLinks();
	const href = useLinkHref();
	if (root.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (root.kind === "failed") return <ErrorLine text={root.error} />;
	if (root.kind === "unavailable") return <RowNote>{root.why ?? t("mobileNoAccess")}</RowNote>;
	const projects = root.held.data.children.rows.filter(
		(row) => row.kind === Project.name && row.presence.kind === "present",
	);
	const visible = matching(projects, query ?? "");
	const panel = (name: Shortcut, icon: ReactNode) => (
		<Button
			hierarchy="tertiary"
			aria-pressed={shortcut === name}
			iconStart={icon}
			data-hooty-work={name}
			onClick={() => {
				search(undefined);
				choose(shortcut === name ? undefined : name);
			}}
		>
			{t(name)}
		</Button>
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
				{panel("mobileFiles", <FolderOpenIcon />)}
				{panel("mobileResults", <DescriptionIcon />)}
				{schedules === undefined ? null : (
					<a data-hooty-mobile-schedules="" href={links.href(schedules, { kind: "app", app: CodingApp })}>
						<CalendarMonthIcon />
						{t("schedules")}
					</a>
				)}
				{panel("mobileTools", <TerminalIcon />)}
			</div>
			{shortcut !== undefined ? (
				<WorkPanel
					key={shortcut}
					workspace={root.held.data.info.workspace}
					shortcut={shortcut}
					query={query ?? ""}
				/>
			) : (
				<>
					<h2>{t("projects")}</h2>
					{visible.length === 0 ? (
						<RowNote>{t(projects.length === 0 ? "mobileNoWork" : "mobileNoProjects")}</RowNote>
					) : null}
					{visible.map(({ workspace, name, kind }) => (
						<div className={styles.project} key={workspace}>
							<a
								className={styles.row}
								data-hooty-mobile-project=""
								href={links.href({ kind: "workspace", workspace }, { kind: "app", app: CodingApp })}
							>
								<span className={styles.glyph}>
									<FolderIcon />
								</span>
								<strong>{names.place(kind, name)}</strong>
							</a>
							<a href={href(homePath(["~new", workspace], CodingApp))} aria-label={t("mobileInProject")}>
								<EditSquareIcon />
							</a>
						</div>
					))}
				</>
			)}
		</>
	);
}

function Account() {
	const { t } = useMessages(messages);
	const me = useMe();
	const modal = useModalRouteHref();
	return (
		<>
			<h1>{t("mobileMe")}</h1>
			{me?.kind === "person" ? (
				<a className={styles.row} data-hooty-mobile-person="" href={modal(MeModalRoute)}>
					<PersonInitial name={me.name} size="small" />
					<span className={styles.copy}>
						<strong>{me.name}</strong>
						<small>{t("profile")}</small>
					</span>
					<ChevronRightIcon />
				</a>
			) : null}
			{me?.kind === "person" && me.owner ? (
				<>
					<h2>{t("mobileConnections")}</h2>
					<div className={styles.card}>
						<a
							className={styles.row}
							data-hooty-mobile-section="cloud"
							href={modal(MeModalRoute, meRoute.format({ kind: "section", name: "cloud" }))}
						>
							<span className={styles.glyph}>
								<CloudIcon />
							</span>
							<strong>{t("cloud")}</strong>
							<ChevronRightIcon />
						</a>
					</div>
				</>
			) : null}
			<h2>{t("mobilePreferences")}</h2>
			<div className={styles.card}>
				<a
					className={styles.row}
					data-hooty-mobile-section="bots"
					href={modal(MeModalRoute, meRoute.format({ kind: "section", name: "bots" }))}
				>
					<span className={styles.glyph}>
						<SmartToyIcon />
					</span>
					<strong>{t("botSettings")}</strong>
					<ChevronRightIcon />
				</a>
				{me?.kind === "person" && me.owner
					? (
							[
								["models", "models", NeurologyIcon],
								["external-tools", "externalTools", PlugConnectIcon],
							] as const
						).map(([section, key, Icon]) => (
							<a
								key={key}
								className={styles.row}
								data-hooty-mobile-section={section}
								href={modal(MeModalRoute, meRoute.format({ kind: "section", name: section }))}
							>
								<span className={styles.glyph}>
									<Icon />
								</span>
								<strong>{t(key)}</strong>
								<ChevronRightIcon />
							</a>
						))
					: null}
				<a className={styles.row} data-hooty-mobile-settings="" href={modal(MeModalRoute)}>
					<span className={styles.glyph}>
						<SettingsIcon />
					</span>
					<strong>{t("settings")}</strong>
					<ChevronRightIcon />
				</a>
			</div>
		</>
	);
}
