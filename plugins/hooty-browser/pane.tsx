import {
	AddIcon,
	ArrowBackIcon,
	CloseSmallIcon,
	ConfirmSheet,
	DescriptionIcon,
	DownloadIcon,
	HistoryIcon,
	ImageIcon,
	LockIcon,
	MoreHorizIcon,
	PublicIcon,
	RefreshIcon,
	SearchIcon,
	SettingsIcon,
	StepsIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { ActivityPanel, StepSummary } from "./activity.tsx";
import { addressTarget, type Engine } from "./address.ts";
import { ChromeView } from "./chrome-view.tsx";
import {
	BLANK_URL,
	BrowserDoor,
	Browsers,
	type BrowserTab,
	type DownloadInfo,
	type TabId,
} from "./contract.ts";
import { Downloads } from "./downloads.tsx";
import { FindBar } from "./find-bar.tsx";
import type { ActivityUpdate } from "./host/activity.ts";
import { Bookmark, Library } from "./library.tsx";
import { LiveView } from "./live-view.tsx";
import { Manage, StopSharing } from "./manage.tsx";
import { messages } from "./messages.ts";
import { type BrowserScope, DocumentText } from "./own-pages.ts";
import styles from "./pane.module.css";
import { ReferencePanel } from "./reference.tsx";
import { RemoteView } from "./remote-view.tsx";
import { Review } from "./review.tsx";
import type { BrowserAccess } from "./stream.ts";
import type { MediaMode, MediaStatus, VideoReceiver } from "./video.ts";
import { SearchHint, useView, ViewControls } from "./view-controls.tsx";

type Props = SidePartProps<TabId | undefined>;
const READ = ["tabs", "environments"] as const;
const TEXT = ["text"] as const;
export function Pane(props: Props) {
	return <LocalPane key={props.session} {...props} />;
}
const NONE = [] as const;
function LocalPane(props: Props) {
	const { t } = useMessages(messages);
	const hold = useHeld(BrowserDoor, { session: props.session }, NONE);
	const door = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction(door);
	const [local, setLocal] = useState<string>();
	const [preview, enable] = useState(false);
	useEffect(() => {
		if (!door) return;
		const abort = new AbortController();
		void overlap(async (ctx) => {
			const { url } = await door.enter({}, ctx);
			const res = await fetch(url, { cache: "no-store", signal: abort.signal });
			if (!res.ok) return "";
			const value = await res.json();
			if (!abort.signal.aborted) enable(value.chromePreview === true);
			return value.remote === true ? "remote" : String(value.local ?? "");
		}).then((result) => {
			if (!abort.signal.aborted)
				setLocal(result.kind === "done" ? result.value : "");
		});
		return () => abort.abort();
	}, [door, overlap]);
	if (local === "remote" && door && location.protocol === "https:")
		return <RemoteView door={door} />;
	if (
		hold.kind === "failed" ||
		hold.kind === "unavailable" ||
		local === "" ||
		local === "remote"
	)
		return <div className={styles.center}>{t("localOnly")}</div>;
	if (!door || !local)
		return <div className={styles.center}>{t("loading")}</div>;
	return <SessionPane {...props} preview={preview} local={local} />;
}
function SessionPane({
	session,
	conversation,
	route,
	local,
	preview,
}: Props & { local: string; preview: boolean }) {
	const { t } = useMessages(messages);
	const scope = { session, local };
	const hold = useHeld(Browsers, scope, READ);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const rows = hold.kind === "ready" ? hold.held.data.tabs.rows : [];
	const row = rows.find((tab) => tab.tab === route.value) ?? rows.at(-1);
	const view = useView(row?.tab);
	const [engine, choose] = useState<Engine>("Bing");
	const [start, setStart] = useState("");
	const [manage, setManage] = useState(false);
	const [chrome, connect] = useState(false);
	const items = hold.kind === "ready" ? hold.held.data.environments : [];
	const active =
		row?.profile === "named"
			? row.profileId
			: row?.profile === "personal"
				? "personal"
				: undefined;
	const name = (tab: BrowserTab) =>
		tab.profile === "named"
			? (items.find((n) => n.id === tab.profileId)?.label ?? t("envNamed"))
			: t(tab.profile === "personal" ? "personal" : "task");
	if (hold.kind !== "ready")
		return (
			<div className={styles.center}>
				{hold.kind === "loading"
					? t("loading")
					: hold.kind === "failed"
						? hold.error
						: (hold.why ?? t("noBrowser"))}
			</div>
		);
	const browser = hold.held.plain;

	const settings = (
		<button
			type="button"
			title={t("manage")}
			aria-label={t("manage")}
			data-open-manage=""
			disabled={action.pending}
			onClick={() => setManage(true)}
		>
			<SettingsIcon />
			{t("manage")}
		</button>
	);

	function open(url?: string) {
		return openIn(row?.profile === "named" ? row.profileId : undefined, url);
	}
	function switchTo(environment?: string) {
		const existing = rows.findLast((t) =>
			environment === undefined
				? t.profile === "personal"
				: t.profile === "named" && t.profileId === environment,
		);
		if (existing) {
			route.go(existing.tab);
			setManage(false);
		} else void openIn(environment);
	}
	async function openIn(environment?: string, url?: string) {
		const result = await action.run((ctx) =>
			browser.open({ url, environment }, ctx),
		);
		if (result.kind === "done") {
			setStart("");
			// Tab rows may arrive before the open RPC resolves. Never dismiss settings opened after a normal launch.
			if (manage) setManage(false);
			route.go(result.value.tab);
		}
	}
	return (
		<section
			className={styles.pane}
			aria-label={t("title")}
			data-browser-pane=""
			ref={view.area}
			data-fullscreen={view.full}
			onKeyDownCapture={(event) => {
				if (event.nativeEvent.isComposing || event.altKey) return;
				if (chrome || manage) {
					if (event.key === "Escape") {
						if (chrome) connect(false);
						else setManage(false);
						event.stopPropagation();
					}
					return;
				}
				const scope = event.currentTarget;
				const key = event.key.toLowerCase();

				if (event.metaKey || event.ctrlKey) {
					if (
						["=", "+", "-", "0"].includes(key) &&
						row &&
						row.holder === "user"
					)
						view.change(key === "0" ? 0 : key === "-" ? -1 : 1);
					else if (key === "l") {
						const address =
							scope.querySelector<HTMLInputElement>("input[name=url]");
						if (!address) return;
						address.focus();
						address.select();
					} else if (key === "d" && row) {
						scope
							.querySelector<HTMLButtonElement>("[data-browser-star]")
							?.click();
					} else if (key === "f" && row) {
						const field = scope.querySelector<HTMLInputElement>(
							"[data-browser-find] input",
						);
						if (field) {
							field.focus();
							field.select();
						} else
							scope
								.querySelector<HTMLButtonElement>("[data-find-toggle]")
								?.click();
					} else return;
				} else if (key === "f11" && row) {
					void view.toggle();
				} else if (key === "escape" && row) {
					if (row.holder === "agent" || row.remote)
						void action.overlap((ctx) =>
							browser.takeControl({ tab: row.tab }, ctx),
						);
					else {
						const close = scope.querySelector<HTMLButtonElement>(
							"[data-browser-find] button:last-of-type,[data-drawer-close]",
						);
						if (close) close.click();
						else if (view.full) void view.toggle();
						else return;
					}
				} else return;
				event.preventDefault();
				event.stopPropagation();
			}}
		>
			{row && !manage && !chrome && rows.length > 1 && (
				<div className={styles.tabs}>
					<div className={styles.strip}>
						{rows.map((item) => {
							const name =
								item.title || (item.url === BLANK_URL ? t("newTab") : item.url);
							return (
								<div
									key={item.tab}
									className={styles.tab}
									data-active={item.tab === row.tab}
								>
									<button
										type="button"
										aria-pressed={item.tab === row.tab}
										title={name}
										onClick={() => route.go(item.tab)}
									>
										{item.private ? <LockIcon /> : <PublicIcon />}
										{item.remote && t("sharingNow")}
										<span>
											{item.profile === "named" &&
												`${items.find((n) => n.id === item.profileId)?.label ?? t("envNamed")} · `}
											{name}
										</span>
									</button>
									<button
										type="button"
										title={t("closeTab")}
										aria-label={`${t("closeTab")} ${name}`}
										onClick={async () => {
											const result = await action.overlap((ctx) =>
												browser.close({ tab: item.tab }, ctx),
											);
											if (result.kind === "done" && item === row)
												route.replace(undefined);
										}}
									>
										<CloseSmallIcon />
									</button>
								</div>
							);
						})}
					</div>
				</div>
			)}
			{action.error && (
				<div role="alert" className={styles.warning}>
					{action.error}
				</div>
			)}
			{chrome && preview ? (
				<ChromeView browser={browser} close={() => connect(false)} />
			) : manage ? (
				<Manage
					scope={scope}
					connect={preview ? () => connect(true) : undefined}
					environments={{
						items,
						active,
						choose: switchTo,
					}}
					key={`${row?.tab}/${row?.epoch}/${row?.documentRev}`}
					browser={browser}
					row={row}
					close={() => setManage(false)}
				/>
			) : row ? (
				<Tab
					environmentName={name(row)}
					session={session}
					key={row.tab}
					zoom={view.zoom}
					engine={engine}
					choose={choose}
					view={view}
					manage={() => setManage(true)}
					full={view.full}
					leave={() => {
						if (view.full) void view.toggle();
					}}
					row={row}
					scope={scope}
					open={open}
					browser={browser}
					conversation={conversation}
				/>
			) : (
				<div className={styles.start}>
					<form
						className={`${styles.center} ${styles.startForm}`}
						onSubmit={(e) => {
							e.preventDefault();
							const target = addressTarget(start, engine);
							if (target) void open(target.url);
						}}
					>
						<span className={styles.startBadge} aria-hidden="true">
							<PublicIcon />
						</span>
						<strong>{t("title")}</strong>
						<small>
							{t("runningMachine")} · {t("personal")}
						</small>
						<div className={styles.search}>
							<input
								aria-label={t("address")}
								maxLength={4096}
								name="url"
								value={start}
								onChange={(e) => setStart(e.target.value)}
								placeholder={t("addressPlaceholder")}
								dir="ltr"
								autoComplete="off"
								spellCheck={false}
							/>
							<button
								type="submit"
								className={styles.primary}
								disabled={action.pending}
							>
								{t(
									action.pending
										? "loading"
										: addressTarget(start, engine)?.kind === "search"
											? "searchNow"
											: "open",
								)}
							</button>
						</div>
						<SearchHint
							text={start}
							engine={engine}
							choose={choose}
							submit={false}
						/>
						{settings}
					</form>
					<Library browser={browser} scope={scope} open={open} />
				</div>
			)}
		</section>
	);
}

function Tab({
	environmentName,
	zoom,
	engine,
	choose,
	view,
	manage,
	full,
	leave,
	scope,
	open,
	row,
	browser,
	session,
	conversation,
}: {
	row: BrowserTab;
	environmentName: string;
	zoom: number;
	engine: Engine;
	choose: (v: Engine) => void;
	view: ReturnType<typeof useView>;
	manage: () => void;
	full: boolean;
	leave: () => void;
	scope: BrowserScope;
	open: (url?: string) => void;
	browser: BrowserAccess;
	session: Props["session"];
	conversation: Props["conversation"];
}) {
	const { t } = useMessages(messages);
	const { tab, url, holder, dialog, fileChooser } = row;
	const { overlap, error } = useAction(browser);
	const [draft, setDraft] = useState<string>();
	const [panel, setPanel] = useState<
		"text" | "downloads" | "library" | "reference"
	>();
	const [finding, find] = useState(false);
	const sound = useRef<VideoReceiver>(undefined);
	const [media, report] = useState<MediaStatus>("jpeg");
	// 本机浏览直接显示原帧，用户选择视频时再启动 WebRTC 转码。
	const [mode, selectMode] = useState<MediaMode>("jpeg");
	const [options, showOptions] = useState(false);
	const [activity, update] = useState<ActivityUpdate>();
	const [history, inspect] = useState(false);
	const [hide, hidePointer] = useState(false);
	const latest = !row.private ? activity?.steps.at(-1) : undefined;
	useEffect(() => {
		if (!latest || panel) inspect(false);
	}, [latest, panel]);
	const [retry, again] = useState(0);
	const video = ["silent", "video", "playing", "muted"].includes(media);
	const mediaText = t(
		media === "fallback"
			? "mediaFailure"
			: media === "connecting"
				? "mediaWait"
				: media === "silent"
					? "mediaSilent"
					: media === "playing"
						? "mediaOff"
						: video
							? "mediaVideo"
							: "mediaJpeg",
	);
	useEffect(() => {
		if (
			row.documentRev ||
			row.private ||
			row.remote?.mode ||
			row.holder !== "user"
		) {
			selectMode((m) => (m === "audio" ? "auto" : m));
			showOptions(false);
		}
	}, [row.documentRev, row.private, row.remote?.mode, row.holder]);
	const documentText = useHeld(
		DocumentText,
		panel === "text"
			? { ...scope, tab, documentRev: row.documentRev }
			: undefined,
		TEXT,
	);
	const text =
		documentText.kind === "ready" ? documentText.held.data.text : undefined;
	const [downloads, setDownloads] = useState<DownloadInfo[]>([]);
	const [confirm, setConfirm] = useState<BrowserTab>();
	const [feedback, setFeedback] = useState("");
	const [chosen, chooseFile] = useState<{ file: File; request: string }>();
	useEffect(() => {
		if (!fileChooser) chooseFile(undefined);
	}, [fileChooser]);
	useEffect(() => {
		if (row.review?.request) {
			setPanel(undefined);
			setFeedback("");
			find(false);
		}
	}, [row.review?.request]);
	useEffect(() => {
		if (!feedback) return;
		const timer = setTimeout(() => setFeedback(""), 6500);
		return () => clearTimeout(timer);
	}, [feedback]);
	const address = useRef<HTMLInputElement>(null);
	const prompt = useRef<HTMLInputElement>(null);
	const [menu, setMenu] = useState(false);
	const more = useRef<HTMLButtonElement>(null);
	const menuPanel = useRef<HTMLDivElement>(null);
	const agent = holder === "agent";
	const blank =
		url === BLANK_URL &&
		(row.profile === "personal" || row.profile === "named") &&
		!row.private &&
		!row.loading;
	const searchable =
		!agent &&
		!row.review &&
		!row.loading &&
		!dialog &&
		!fileChooser &&
		url !== BLANK_URL;
	const canCite =
		searchable &&
		!row.private &&
		!row.remote &&
		holder === "user" &&
		!!row.origin;
	const referenceKey = [
		conversation,
		row.documentRev,
		row.epoch,
		row.viewportWidth,
		row.viewportHeight,
	].join(":");
	const [chosenPage, pickPage] = useState("");
	const samePage = canCite && chosenPage === referenceKey;
	useEffect(() => {
		if (!samePage && panel === "reference") setPanel(undefined);
	}, [samePage, panel]);
	const takeOver = useRef<HTMLButtonElement>(null);
	const initiated = useRef(false);
	useEffect(() => {
		// A tab opened by a tool must not steal focus while the person is typing in chat.
		if (agent && initiated.current)
			takeOver.current?.focus({ preventScroll: true });
		initiated.current = false;
	}, [agent]);
	useEffect(() => {
		if (row.private && panel === "library") setPanel(undefined);
	}, [row.private, panel]);
	useEffect(() => {
		if (!searchable || panel) find(false);
	}, [searchable, panel]);
	useEffect(() => {
		if (url === BLANK_URL) address.current?.focus();
	}, [url]);
	useEffect(() => {
		if (!menu) return;
		const down = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (
				target &&
				(menuPanel.current?.contains(target) || more.current?.contains(target))
			)
				return;
			setMenu(false);
		};
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") setMenu(false);
		};
		window.addEventListener("pointerdown", down, true);
		window.addEventListener("keydown", key, true);
		return () => {
			window.removeEventListener("pointerdown", down, true);
			window.removeEventListener("keydown", key, true);
		};
	}, [menu]);
	useEffect(() => {
		if (full) setMenu(false);
	}, [full]);
	function upload(file: File, request: string) {
		if (file.size > 4 * 1024 * 1024) {
			setFeedback(t("tooLarge"));
			return;
		}
		const reader = new FileReader();
		reader.onerror = () => setFeedback(t("uploadFailed"));
		reader.onload = () => {
			const data = String(reader.result).split(",")[1] ?? "";
			void overlap((ctx) =>
				browser.chooseFile(
					{ tab, request, name: file.name, mime: file.type, data },
					ctx,
				),
			);
		};
		reader.readAsDataURL(file);
	}
	return (
		<>
			<form
				className={styles.toolbar}
				onSubmit={async (e) => {
					e.preventDefault();
					const target = addressTarget(
						address.current?.value ?? "",
						engine,
					)?.url;
					if (!target) return;
					const result = await overlap((ctx) =>
						browser.navigate({ tab, url: target }, ctx),
					);
					if (result.kind === "done") {
						setDraft(undefined);
						address.current?.blur();
					}
				}}
			>
				<div className={styles.addressRow}>
					<div className={styles.navGroup}>
						<button
							type="button"
							aria-label={t("back")}
							title={t("back")}
							disabled={!row.canGoBack}
							onClick={() => overlap((ctx) => browser.back({ tab }, ctx))}
						>
							<ArrowBackIcon />
						</button>
						<button
							type="button"
							aria-label={t("forward")}
							title={t("forward")}
							disabled={!row.canGoForward}
							className={styles.forward}
							onClick={() => overlap((ctx) => browser.forward({ tab }, ctx))}
						>
							<ArrowBackIcon />
						</button>
						<button
							type="button"
							aria-label={t("reload")}
							title={t("reload")}
							onClick={() => overlap((ctx) => browser.reload({ tab }, ctx))}
						>
							<RefreshIcon />
						</button>
					</div>
					<div className={styles.addressField}>
						<input
							ref={address}
							name="url"
							value={draft ?? (url === BLANK_URL ? "" : url)}
							dir="ltr"
							autoComplete="off"
							spellCheck={false}
							aria-label={t("address")}
							placeholder={t("addressPlaceholder")}
							maxLength={4096}
							onFocus={(e) => e.currentTarget.select()}
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									setDraft(undefined);
									e.currentTarget.blur();
								}
							}}
						/>
					</div>
					<Bookmark browser={browser} row={row} scope={scope} />
					<button
						type="button"
						className={styles.iconButton}
						data-new-tab=""
						aria-label={t("newTab")}
						title={`${t("newTab")} · ${row.profile === "named" ? environmentName : t("personal")}`}
						onClick={() => open()}
					>
						<AddIcon />
					</button>
					<button
						type="button"
						ref={more}
						className={styles.iconButton}
						data-more-menu=""
						aria-label={t("menu")}
						aria-expanded={menu}
						title={t("menu")}
						onClick={() => setMenu(!menu)}
					>
						<MoreHorizIcon />
					</button>
					<div
						ref={menuPanel}
						className={styles.menu}
						data-browser-menu=""
						hidden={!menu}
						onClickCapture={(e) => {
							if (
								(e.target as Element).closest(
									"[data-browser-fullscreen], [data-open-manage]",
								)
							)
								setMenu(false);
						}}
					>
						<div className={styles.menuStatus}>
							<i data-agent={agent} />
							<span className={styles.statusText}>
								<bdi data-env-current={row.profile}>{environmentName}</bdi> ·{" "}
								{t(
									row.private
										? "privateOn"
										: row.remote?.mode === "control"
											? "remoteDriver"
											: agent
												? "agentControls"
												: "youControl",
								)}
							</span>
						</div>
						<ViewControls view={view} disabled={row.holder !== "user"} />
						<button
							type="button"
							title={t("manage")}
							aria-label={t("manage")}
							data-open-manage=""
							onClick={() => manage()}
						>
							<SettingsIcon />
							{t("manage")}
						</button>
					</div>
				</div>
				<div className={styles.toolActions}>
					<div className={styles.actionGroup}>
						<button
							type="button"
							title={t("citeTitle")}
							aria-label={t("citeTitle")}
							data-cite=""
							aria-pressed={panel === "reference"}
							disabled={!canCite}
							onClick={() => {
								showOptions(false);
								pickPage(referenceKey);
								setPanel(panel === "reference" ? undefined : "reference");
							}}
						>
							<svg
								viewBox="0 0 20 20"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.65"
								strokeLinecap="round"
								aria-hidden="true"
							>
								<path d="M3 7V3h4m6 0h4v4M3 13v4h4m6 0h4v-4M8 8H6v3h2l-1 2m7-5h-2v3h2l-1 2" />
							</svg>
							<span className={styles.actionLabel}>{t("citeShort")}</span>
						</button>
						<button
							type="button"
							data-find-toggle=""
							title={t(agent ? "takeToFind" : "find")}
							aria-label={t("find")}
							aria-pressed={finding}
							disabled={!searchable}
							onClick={() => {
								setPanel(undefined);
								find(!finding);
							}}
						>
							<SearchIcon />
							<span className={styles.actionLabel}>{t("findShort")}</span>
						</button>
						<button
							type="button"
							data-library-toggle=""
							title={t("library")}
							aria-label={t("library")}
							aria-pressed={panel === "library" || (blank && !panel)}
							disabled={
								row.private || row.profile === "task" || (blank && !panel)
							}
							onClick={() =>
								setPanel(panel === "library" || blank ? undefined : "library")
							}
						>
							<HistoryIcon />
							<span className={styles.actionLabel}>{t("libraryShort")}</span>
						</button>
						<button
							type="button"
							data-browser-text=""
							aria-label={t("pageText")}
							title={t("pageText")}
							aria-pressed={panel === "text"}
							disabled={!!dialog}
							onClick={() => setPanel(panel === "text" ? undefined : "text")}
						>
							<DescriptionIcon />
							<span className={styles.actionLabel}>{t("textShort")}</span>
						</button>
						<button
							type="button"
							data-download-toggle=""
							data-received={downloads.length > 0}
							aria-label={t("downloads")}
							title={t("downloads")}
							aria-pressed={panel === "downloads"}
							onClick={() =>
								setPanel(panel === "downloads" ? undefined : "downloads")
							}
						>
							<DownloadIcon />
							<span className={styles.actionLabel}>{t("downloads")}</span>
						</button>
					</div>
					{!blank && (
						<button
							type="button"
							className={styles.mediaButton}
							aria-expanded={options}
							data-media-status={media}
							title={mediaText}
							aria-label={t("mediaTitle")}
							onClick={() => {
								inspect(false);
								setMenu(false);
								showOptions(!options);
							}}
						>
							<ImageIcon />
						</button>
					)}
					{latest && (
						<button
							type="button"
							data-activity-toggle={latest.state}
							title={t("stepTitle")}
							aria-label={t("stepTitle")}
							aria-expanded={history}
							onClick={() => {
								showOptions(false);
								setMenu(false);
								inspect(!history);
							}}
						>
							<StepsIcon />
							<span className={styles.activityLabel}>
								<StepSummary step={latest} />
							</span>
						</button>
					)}
					<button
						type="button"
						data-private-toggle=""
						aria-pressed={row.private}
						aria-label={t("privateMode")}
						title={t(row.private ? "privateOn" : "privateOff")}
						onClick={() => {
							setMenu(false);
							void overlap((ctx) =>
								browser.setPrivate({ tab, private: !row.private }, ctx),
							);
						}}
					>
						<LockIcon />
					</button>
					{agent ? (
						<button
							type="button"
							className={styles.primary}
							ref={takeOver}
							onClick={() =>
								overlap((ctx) => browser.takeControl({ tab }, ctx))
							}
						>
							{t("takeOver")}
						</button>
					) : (
						<button
							type="button"
							disabled={
								row.private ||
								!!row.remote ||
								row.loading ||
								!row.origin ||
								!!dialog ||
								!!fileChooser ||
								!!row.review
							}
							data-hand-off=""
							className={styles.primary}
							onClick={() => {
								setMenu(false);
								leave();
								initiated.current = true;
								setConfirm(row);
							}}
						>
							{t("handOff")}
						</button>
					)}
				</div>
				<SearchHint text={draft} engine={engine} choose={choose} />
			</form>
			{full && (
				<div className={styles.site} dir="ltr">
					{row.origin || t("newTab")}
				</div>
			)}
			{finding && searchable && (
				<FindBar
					key={`${row.documentRev}-${row.epoch}`}
					browser={browser}
					row={row}
					close={() => find(false)}
				/>
			)}
			<div className={styles.progress} data-loading={row.loading} />
			{(error || row.error || row.notice || feedback) && (
				<output className={styles.warning}>
					{error || row.notice || feedback || row.error}
				</output>
			)}
			{row.review && (
				<Review
					key={row.review.request}
					info={row.review}
					browser={browser}
					tab={tab}
					report={setFeedback}
				/>
			)}
			{dialog && (
				<form
					className={styles.question}
					onSubmit={(e) => {
						e.preventDefault();
						void overlap((ctx) =>
							browser.respondDialog(
								{
									tab,
									request: dialog.request,
									accept: true,
									promptText: prompt.current?.value,
								},
								ctx,
							),
						);
					}}
				>
					<strong>
						{t("dialogTitle")} · {row.origin}
					</strong>
					<div>{dialog.message}</div>
					{dialog.kind === "prompt" && (
						<input
							key={dialog.request}
							aria-label={t("dialogPrompt")}
							ref={prompt}
							defaultValue={dialog.defaultPrompt}
						/>
					)}
					<button type="submit" className={styles.primary}>
						{t("dialogAccept")}
					</button>
					{dialog.kind !== "alert" && (
						<button
							type="button"
							onClick={() =>
								overlap((ctx) =>
									browser.respondDialog(
										{ tab, request: dialog.request, accept: false },
										ctx,
									),
								)
							}
						>
							{t("dialogCancel")}
						</button>
					)}
				</form>
			)}
			{fileChooser && (
				<div className={styles.question}>
					<strong>
						{t("fileTitle")} · {row.origin}
					</strong>
					<input
						key={fileChooser.request}
						aria-label={t("fileChoose")}
						type="file"
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) {
								setFeedback("");
								chooseFile({ file, request: fileChooser.request });
							}
						}}
					/>
					{chosen?.request === fileChooser.request && (
						<div>
							<bdi>{chosen.file.name}</bdi> ·{" "}
							{chosen.file.size.toLocaleString()} B{" "}
							<button
								type="button"
								className={styles.primary}
								onClick={() => {
									upload(chosen.file, chosen.request);
									chooseFile(undefined);
								}}
							>
								{t("confirmFile")}
							</button>
						</div>
					)}
					<button
						type="button"
						onClick={() => {
							chooseFile(undefined);
							setFeedback("");
							void overlap((ctx) =>
								browser.cancelFileChooser(
									{ tab, request: fileChooser.request },
									ctx,
								),
							);
						}}
					>
						{t("fileCancel")}
					</button>
				</div>
			)}
			<div className={styles.body}>
				{/* Downloads may start from a direct URL without ever replacing about:blank. Keep the stream alive. */}
				<LiveView
					open={open}
					activity={hide ? undefined : activity}
					update={update}
					mode={mode}
					report={report}
					sound={sound}
					retry={retry}
					covered={blank || !!panel}
					zoom={zoom}
					browser={browser}
					row={row}
					downloads={setDownloads}
				/>
				{!row.private &&
					row.profile !== "task" &&
					((blank && !panel) || panel === "library") && (
						<div className={styles.drawer}>
							<Library
								environment={
									row.profile === "named" ? row.profileId : undefined
								}
								browser={browser}
								scope={scope}
								beforeConfirm={leave}
								open={(target) => {
									setPanel(undefined);
									if (blank) {
										setDraft(undefined);
										void overlap((ctx) =>
											browser.navigate({ tab, url: target }, ctx),
										);
									} else open(target);
								}}
								close={blank ? undefined : () => setPanel(undefined)}
							/>
						</div>
					)}
				{samePage && panel === "reference" && (
					<ReferencePanel
						key={referenceKey}
						row={row}
						session={session}
						conversation={conversation}
						browser={browser}
						close={() => setPanel(undefined)}
						done={() => {
							leave();
							setPanel(undefined);
							setFeedback(t("draftAdded"));
						}}
					/>
				)}
				{(panel === "text" || panel === "downloads") && (
					<div className={styles.drawer}>
						<div className={styles.bar}>
							<strong>{t(panel === "text" ? "pageText" : "downloads")}</strong>
							{panel === "text" && (
								<button
									type="button"
									disabled={!text}
									onClick={async () => {
										try {
											await navigator.clipboard.writeText(text ?? "");
											setFeedback(t("copied"));
										} catch {
											setFeedback(t("copyFailed"));
										}
									}}
								>
									{t("copyText")}
								</button>
							)}
							<button
								type="button"
								aria-label={t("close")}
								data-drawer-close=""
								onClick={() => {
									setPanel(undefined);
									setFeedback("");
								}}
							>
								<CloseSmallIcon />
							</button>
						</div>
						{panel === "text" ? (
							<pre>
								{documentText.kind === "failed"
									? documentText.error
									: documentText.kind === "unavailable"
										? (documentText.why ?? t("noTab"))
										: (text ?? t("loading"))}
							</pre>
						) : (
							<Downloads tab={tab} browser={browser} items={downloads} />
						)}
					</div>
				)}
			</div>
			{row.remote && (
				<div className={styles.bar} data-sharing="">
					<span>
						HTTPS ·{" "}
						{t(row.remote.mode === "view" ? "remoteViewer" : "remoteDriver")} ·{" "}
						{new Date(row.remote.until).toLocaleTimeString()}
					</span>
					<StopSharing browser={browser} row={row} />
				</div>
			)}
			{row.closeAt && (
				<output className={styles.warning}>
					{t("autoClose")} {new Date(row.closeAt).toLocaleTimeString()}
				</output>
			)}
			{history && activity && latest && (
				<ActivityPanel
					activity={activity}
					hide={hide}
					change={hidePointer}
					close={() => inspect(false)}
				/>
			)}
			{options && (
				<div className={styles.mediaSettings} data-media-settings="">
					<header>
						<strong>{t("mediaTitle")}</strong>
						<button
							type="button"
							aria-label={t("close")}
							onClick={() => showOptions(false)}
						>
							<CloseSmallIcon />
						</button>
					</header>
					<p>{media === "playing" ? "WebRTC" : mediaText}</p>
					<div>
						<button
							type="button"
							aria-pressed={mode !== "jpeg"}
							onClick={() => {
								selectMode("auto");
								again((i) => i + 1);
							}}
							data-media-auto=""
						>
							{t("mediaAuto")}
						</button>
						<button
							type="button"
							aria-pressed={mode === "jpeg"}
							data-media-jpeg=""
							onClick={() => selectMode("jpeg")}
						>
							{t("mediaStill")}
						</button>
					</div>
					{video && (
						<>
							<p>{t("mediaHint")}</p>
							{media === "muted" || media === "playing" ? (
								<button
									type="button"
									data-media-sound=""
									onClick={() => sound.current?.sound(media !== "playing")}
								>
									{t(media === "playing" ? "mediaOff" : "mediaOn")}
								</button>
							) : (
								<button
									type="button"
									data-media-detect=""
									onClick={() => {
										selectMode("audio");
										again((i) => i + 1);
									}}
								>
									{t("mediaAudio")}
								</button>
							)}
						</>
					)}
				</div>
			)}
			{confirm && (
				<ConfirmSheet
					title={t("handOff")}
					text={
						<>
							{t("handoffNote")}
							<br />
							<bdi>{confirm.origin}</bdi>
						</>
					}
					act={t("handOff")}
					danger={false}
					onClose={() => setConfirm(undefined)}
					onConfirm={(ctx) =>
						browser.handOff(
							{
								tab,
								taskId: conversation,
								epoch: confirm.epoch,
								documentRev: confirm.documentRev,
							},
							ctx,
						)
					}
				/>
			)}
		</>
	);
}
