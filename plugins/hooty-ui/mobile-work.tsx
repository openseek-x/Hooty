import { Button } from "@earendil-works/elanor-react";
import { epochNow, HOOTY_CLOUD, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	ArrowBackIcon,
	ChatBubbleIcon,
	ChevronRightIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	RowNote,
	SettingsEthernetIcon,
	useAction,
	useKindIcon,
	useLinks,
	useMessages,
	useMessageText,
	useNames,
	useRegistry,
	useSelection,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { FilesPane } from "@earendil-works/pi-roam/v1/web/files";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { PaperPane } from "./bot-paper.tsx";
import { messages } from "./messages.ts";
import styles from "./mobile.module.css";
import { matching, timeOptions } from "./mobile-list.ts";
import { hooty } from "./plugin.ts";
import { MobileResults, RecentSessions } from "./recent-sessions.ts";

export type Shortcut = "mobileFiles" | "mobileTools" | "mobileResults";

export function WorkPanel({
	workspace,
	shortcut,
	query,
	onBack,
}: {
	workspace: WorkspaceId;
	shortcut: Shortcut;
	query: string;
	onBack?: () => void;
}) {
	const { t } = useMessages(messages);
	return (
		<section aria-label={t(shortcut)}>
			{onBack ? (
				<div className={styles.panelHead}>
					<button type="button" className={styles.backChip} data-hooty-work-back="" onClick={onBack}>
						<ArrowBackIcon />
						<span>{t("mobileBackToProjects")}</span>
					</button>
				</div>
			) : null}
			{shortcut === "mobileResults" && <Results workspace={workspace} query={query} />}
			{shortcut === "mobileTools" && HOOTY_CLOUD.has.ports && <Ports workspace={workspace} />}
			<h2>{t(shortcut === "mobileResults" ? "paperMine" : "mobileChooseChat")}</h2>
			<Chats workspace={workspace} shortcut={shortcut} query={query} />
		</section>
	);
}

function resultTone(kind: string): "info" | "warn" | "success" | "soft" {
	if (kind === DocumentKind.name) return "info";
	if (kind === BoardKind.name) return "warn";
	if (kind === WidgetKind.name) return "success";
	return "soft";
}

function Results({ workspace, query }: { workspace: WorkspaceId; query: string }) {
	const { t, locale } = useMessages(messages);
	const links = useLinks();
	const names = useNames();
	const icon = useKindIcon();
	const results = useSelection(MobileResults, { workspace, screen: hooty.id("mobile-results-list") });
	const action = useAction();
	if (results.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (results.kind === "unavailable") return <RowNote>{results.why ?? t("mobileNoAccess")}</RowNote>;
	if (results.kind === "failed") return <ErrorLine text={results.error} />;
	const rows = matching(results.rows, query);
	const now = new Date(epochNow());
	return (
		<>
			<h2>{t("mobileResults")}</h2>
			{rows.length > 0 ? (
				<div className={styles.card}>
					{rows.map((row) => {
						const Icon = icon(row.kind);
						const at = new Date(row.touchedAt);
						return (
							<a
								key={row.row}
								data-hooty-mobile-result=""
								className={styles.row}
								href={links.href(
									{ kind: "thing", workspace: row.parent, thing: row.row },
									{ kind: "app", app: CodingApp },
								)}
							>
								<span className={styles.glyph} data-tone={resultTone(row.kind)}>
									<Icon />
								</span>
								<span className={styles.copy}>
									<strong>{names.thing(row.kind, row.name)}</strong>
									<small>{at.toLocaleString(locale, timeOptions(at, now))}</small>
								</span>
								<ChevronRightIcon />
							</a>
						);
					})}
				</div>
			) : (
				<RowNote>{t(results.rows.length ? "mobileNoResultMatches" : "mobileNoResults")}</RowNote>
			)}
			{results.moreAfter && (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run(results.more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}

// 转发的读写权限和是否允许开启共享由原有机器设置页决定。
function Ports({ workspace }: { workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const devices = useThings(workspace, { kind: ThisDevice });
	if (devices.kind === "failed") return <ErrorLine text={devices.error} />;
	if (devices.kind !== "ready" || devices.rows.length === 0) return null;
	return (
		<div className={styles.card}>
			{devices.rows.map(({ thing }) => (
				<a
					key={thing}
					data-hooty-mobile-ports=""
					className={styles.row}
					href={links.href({ kind: "thing", workspace, thing }, { kind: "settings" })}
				>
					<span className={styles.glyph} data-tone="info">
						<SettingsEthernetIcon />
					</span>
					<strong>{t("mobilePorts")}</strong>
					<ChevronRightIcon />
				</a>
			))}
		</div>
	);
}

// 文件、终端、改动和个人文稿都有所属会话。保留原来的会话地址和返回栈。
function Chats({ workspace, shortcut, query }: { workspace: WorkspaceId; shortcut: Shortcut; query: string }) {
	const { t, locale } = useMessages(messages);
	const links = useLinks();
	const text = useMessageText();
	const parts = useRegistry(SessionParts);
	const [expanded, expand] = useState<WorkspaceId>();
	const sessions = useSelection(RecentSessions, { workspace, screen: hooty.id("mobile-work-chats") });
	const action = useAction();
	if (sessions.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (sessions.kind === "unavailable") return <RowNote>{sessions.why ?? t("mobileNoAccess")}</RowNote>;
	if (sessions.kind === "failed") return <ErrorLine text={sessions.error} />;
	const rows = matching(sessions.rows, query);
	const now = new Date(epochNow());
	const href = (session: WorkspaceId, part: string) =>
		links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp, piece: ["~side", part] });
	return (
		<>
			{rows.length === 0 ? (
				<RowNote>{t(sessions.rows.length ? "mobileNoMatches" : "mobileEmpty")}</RowNote>
			) : shortcut !== "mobileTools" ? (
				<div className={styles.card}>
					{rows.map(({ row, name, touchedAt }) => {
						const label = name || t("mobileNew");
						const at = new Date(touchedAt);
						return (
							<a
								className={styles.row}
								data-hooty-mobile-open={shortcut}
								key={row}
								href={href(row, shortcut === "mobileFiles" ? FilesPane.part : PaperPane.part)}
							>
								<span className={styles.glyph} data-tone={shortcut === "mobileFiles" ? "info" : "warn"}>
									<ChatBubbleIcon />
								</span>
								<span className={styles.copy}>
									<strong>{label}</strong>
									<small>{at.toLocaleString(locale, timeOptions(at, now))}</small>
								</span>
								<ChevronRightIcon />
							</a>
						);
					})}
				</div>
			) : (
				<div className={styles.toolList}>
					{rows.map(({ row, name, touchedAt }) => {
						const label = name || t("mobileNew");
						const at = new Date(touchedAt);
						const isOpen = expanded === row;
						return (
							<div className={styles.toolGroup} key={row}>
								<button
									type="button"
									className={styles.toolTrigger}
									data-hooty-mobile-tools=""
									aria-expanded={isOpen}
									onClick={() => expand(isOpen ? undefined : row)}
								>
									<span className={styles.glyph} data-tone="info">
										<ChatBubbleIcon />
									</span>
									<span className={styles.copy}>
										<strong>{label}</strong>
										<small>{at.toLocaleString(locale, timeOptions(at, now))}</small>
									</span>
									{isOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
								</button>
								{isOpen && (
									<div className={styles.toolParts}>
										{parts?.map((entry) =>
											entry.slot === "side" && entry.opens === "menu" && entry.part !== FilesPane.part ? (
												<a
													key={entry.part}
													className={styles.toolChip}
													data-hooty-mobile-part={entry.part}
													href={href(row, entry.part)}
												>
													<entry.icon />
													<span>{text(entry.title)}</span>
												</a>
											) : null,
										)}
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}
			{sessions.moreAfter && (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run(sessions.more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}
