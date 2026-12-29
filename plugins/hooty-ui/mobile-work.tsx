import { Button } from "@earendil-works/elanor-react";
import { HOOTY_CLOUD, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	ChatBubbleIcon,
	ChevronRightIcon,
	ErrorLine,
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
import { matching } from "./mobile-list.ts";
import { hooty } from "./plugin.ts";
import { MobileResults, RecentSessions } from "./recent-sessions.ts";

export type Shortcut = "mobileFiles" | "mobileTools" | "mobileResults";

export function WorkPanel({
	workspace,
	shortcut,
	query,
}: {
	workspace: WorkspaceId;
	shortcut: Shortcut;
	query: string;
}) {
	const { t } = useMessages(messages);
	return (
		<section aria-label={t(shortcut)}>
			{shortcut === "mobileResults" && <Results workspace={workspace} query={query} />}
			{shortcut === "mobileTools" && HOOTY_CLOUD.has.ports && <Ports workspace={workspace} />}
			<h2>{t(shortcut === "mobileResults" ? "paperMine" : "mobileChooseChat")}</h2>
			<Chats workspace={workspace} shortcut={shortcut} query={query} />
		</section>
	);
}

function Results({ workspace, query }: { workspace: WorkspaceId; query: string }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const names = useNames();
	const icon = useKindIcon();
	const results = useSelection(MobileResults, { workspace, screen: hooty.id("mobile-results-list") });
	const action = useAction();
	if (results.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (results.kind === "unavailable") return <RowNote>{results.why ?? t("mobileNoAccess")}</RowNote>;
	if (results.kind === "failed") return <ErrorLine text={results.error} />;
	const rows = matching(results.rows, query);
	return (
		<>
			<h2>{t("mobileResults")}</h2>
			{!rows.length && <RowNote>{t(results.rows.length ? "mobileNoResultMatches" : "mobileNoResults")}</RowNote>}
			{rows.map((row) => {
				const Icon = icon(row.kind);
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
						<span className={styles.glyph}>
							<Icon />
						</span>
						<strong>{names.thing(row.kind, row.name)}</strong>
						<ChevronRightIcon />
					</a>
				);
			})}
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
	if (devices.kind !== "ready") return null;
	return devices.rows.map(({ thing }) => (
		<a
			key={thing}
			data-hooty-mobile-ports=""
			className={styles.row}
			href={links.href({ kind: "thing", workspace, thing }, { kind: "settings" })}
		>
			<span className={styles.glyph}>
				<SettingsEthernetIcon />
			</span>
			<strong>{t("mobilePorts")}</strong>
			<ChevronRightIcon />
		</a>
	));
}

// 文件、终端、改动和个人文稿都有所属会话。保留原来的会话地址和返回栈。
function Chats({ workspace, shortcut, query }: { workspace: WorkspaceId; shortcut: Shortcut; query: string }) {
	const { t } = useMessages(messages);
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
	const href = (session: WorkspaceId, part: string) =>
		links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp, piece: ["~side", part] });
	return (
		<>
			{!rows.length && <RowNote>{t(sessions.rows.length ? "mobileNoMatches" : "mobileEmpty")}</RowNote>}
			{rows.map(({ row, name }) => {
				const label = name || t("mobileNew");
				if (shortcut !== "mobileTools")
					return (
						<a
							className={styles.row}
							data-hooty-mobile-open={shortcut}
							key={row}
							href={href(row, shortcut === "mobileFiles" ? FilesPane.part : PaperPane.part)}
						>
							<span className={styles.glyph}>
								<ChatBubbleIcon />
							</span>
							<strong>{label}</strong>
							<ChevronRightIcon />
						</a>
					);
				return (
					<div key={row}>
						<Button
							hierarchy="tertiary"
							data-hooty-mobile-tools=""
							aria-expanded={expanded === row}
							iconStart={<ChatBubbleIcon />}
							onClick={() => expand(expanded === row ? undefined : row)}
						>
							{label}
						</Button>
						{expanded === row && (
							<div className={styles.shortcuts}>
								{parts?.map((entry) =>
									entry.slot === "side" && entry.opens === "menu" && entry.part !== FilesPane.part ? (
										<a key={entry.part} data-hooty-mobile-part={entry.part} href={href(row, entry.part)}>
											<entry.icon />
											{text(entry.title)}
										</a>
									) : null,
								)}
							</div>
						)}
					</div>
				);
			})}
			{sessions.moreAfter && (
				<Button hierarchy="tertiary" pending={action.pending} onClick={() => action.run(sessions.more)}>
					{t("more")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</>
	);
}
