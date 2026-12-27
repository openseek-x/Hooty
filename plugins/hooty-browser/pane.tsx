import {
	AddIcon,
	ArrowBackIcon,
	CloseSmallIcon,
	ConfirmSheet,
	DescriptionIcon,
	DownloadIcon,
	HistoryIcon,
	LockIcon,
	PublicIcon,
	RefreshIcon,
	SearchIcon,
	SettingsIcon,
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
import { useEnvironments } from "./environments.tsx";
import { FindBar } from "./find-bar.tsx";
import type { ActivityUpdate } from "./host/activity.ts";
import { Bookmark, Library } from "./library.tsx";
import { LiveView } from "./live-view.tsx";
import { Manage, StopSharing } from "./manage.tsx";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import { ReferencePanel } from "./reference.tsx";
import { RemoteView } from "./remote-view.tsx";
import { Review } from "./review.tsx";
import type { BrowserAccess } from "./stream.ts";
import type { MediaMode, MediaStatus, VideoReceiver } from "./video.ts";
import { SearchHint, useView, ViewControls } from "./view-controls.tsx";

type Props = SidePartProps<TabId | undefined>;
const READ = ["tabs", "libraryRevision"] as const;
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
	const hold = useHeld(Browsers, { session, local }, READ);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const rows = hold.kind === "ready" ? hold.held.data.tabs.rows : [];
	const row = rows.find((tab) => tab.tab === route.value) ?? rows.at(-1);
	const view = useView(row?.tab);
	const [engine, choose] = useState<Engine>("Bing");
	const [start, setStart] = useState("");
	const [manage, setManage] = useState(false);
	const [chrome, connect] = useState(false);
	const [refresh, bump] = useState(0);
	const items = useEnvironments(
		hold.kind === "ready" ? hold.held.plain : undefined,
		hold.kind === "ready" ? hold.held.data.libraryRevision : 0,
		[manage, refresh, rows.length, row?.tab].join(":"),
	);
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

	const revision = hold.held.data.libraryRevision;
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
			{!row && t("manage")}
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
			{row && !manage && !chrome && (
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
					<button
						type="button"
						data-new-tab=""
						aria-label={t("newTab")}
						title={`${t("newTab")} · ${row.profile === "named" ? name(row) : t("personal")}`}
						disabled={action.pending}
						onClick={() => open()}
					>
						<AddIcon />
					</button>
					<ViewControls view={view} disabled={row.holder !== "user"} />
					{settings}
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
					connect={preview ? () => connect(true) : undefined}
					environments={{
						items,
						active,
						choose: switchTo,
						refresh: () => bump((n) => n + 1),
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
					full={view.full}
					leave={() => {
						if (view.full) void view.toggle();
					}}
					row={row}
					revision={revision}
					open={open}
					browser={browser}
					conversation={conversation}
				/>
			) : (
				<div className={styles.start}>
					<form
						className={styles.center}
						onSubmit={(e) => {
							e.preventDefault();
							const target = addressTarget(start, engine);
							if (target) void open(target.url);
						}}
					>
						<PublicIcon />
						<strong>{t("title")}</strong>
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
						<small>
							{t("runningMachine")} · {t("personal")}
						</small>
						{settings}
					</form>
					<Library browser={browser} revision={revision} open={open} />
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
	full,
	leave,
	revision,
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
	full: boolean;
	leave: () => void;
	revision: number;
	open: (url: string) => void;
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
	const [mode, selectMode] = useState<MediaMode>("auto");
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
		if (row.documentRev || row.private || row.remote || row.holder !== "user") {
			selectMode((m) => (m === "audio" ? "auto" : m));
			showOptions(false);
		}
	}, [row.documentRev, row.private, row.remote?.mode, row.holder]);
	const [text, setText] = useState<string>();
	const [downloads, setDownloads] = useState<DownloadInfo[]>([]);
	const [confirm, setConfirm] = useState<BrowserTab>();
	const [feedback, setFeedback] = useState("");
	const [chosen, chooseFile] = useState<{ file: File; request: string }>();
	useEffect(() => {
		if (!fileChooser) chooseFile(undefined);
	}, [fileChooser]);
	useEffect(() => {
		if (row.review) {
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
		if (panel !== "text") return;
		let canceled = false;
		setText(undefined);
		void overlap((ctx) => browser.text({ tab }, ctx)).then((result) => {
			if (!canceled && result.kind === "done") setText(result.value.text);
		});
		return () => {
			canceled = true;
		};
	}, [panel, browser, tab, overlap, row.documentRev]);
	async function refreshDownloads() {
		const result = await overlap((ctx) => browser.downloads({ tab }, ctx));
		if (result.kind === "done") setDownloads(result.value.downloads);
	}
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
				<Bookmark browser={browser} row={row} revision={revision} />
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
				</button>
				<button
					type="button"
					data-library-toggle=""
					title={t("library")}
					aria-label={t("library")}
					aria-pressed={panel === "library" || (blank && !panel)}
					disabled={row.private || row.profile === "task" || (blank && !panel)}
					onClick={() =>
						setPanel(panel === "library" || blank ? undefined : "library")
					}
				>
					<HistoryIcon />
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
				</button>
				<button
					type="button"
					data-download-toggle=""
					data-received={downloads.length > 0}
					aria-label={t("downloads")}
					title={t("downloads")}
					aria-pressed={panel === "downloads"}
					onClick={async () => {
						if (panel === "downloads") return setPanel(undefined);
						setPanel("downloads");
						await refreshDownloads();
					}}
				>
					<DownloadIcon />
				</button>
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
								revision={revision}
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
							<pre>{text ?? t("loading")}</pre>
						) : (
							<Downloads
								tab={tab}
								browser={browser}
								items={downloads}
								refresh={refreshDownloads}
							/>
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
			<footer className={styles.bar}>
				<span
					title={
						row.grantUntil
							? `${t("grantEnds")} ${new Date(row.grantUntil).toLocaleTimeString()}`
							: t("runningMachine")
					}
				>
					<i data-agent={agent} />
					<bdi data-env-current={row.profile}>{environmentName}</bdi> ·{" "}
					{t(
						row.private
							? "privateOn"
							: row.remote?.mode === "control"
								? "remoteDriver"
								: agent
									? "agentControls"
									: "youControl",
					)}{" "}
					{latest && (
						<button
							type="button"
							data-activity-toggle={latest.state}
							title={t("stepTitle")}
							aria-label={t("stepTitle")}
							aria-expanded={history}
							onClick={() => {
								showOptions(false);
								inspect(!history);
							}}
						>
							<StepSummary step={latest} />
						</button>
					)}
				</span>
				{!blank && (
					<button
						type="button"
						aria-expanded={options}
						data-media-status={media}
						title={mediaText}
						aria-label={t("mediaTitle")}
						onClick={() => {
							inspect(false);
							showOptions(!options);
						}}
					>
						{video ? "WebRTC" : "JPEG"}
						{media === "playing" ? " ♪" : ""}
					</button>
				)}
				<button
					type="button"
					data-private-toggle=""
					aria-pressed={row.private}
					title={t(row.private ? "privateOn" : "privateOff")}
					onClick={() =>
						overlap((ctx) =>
							browser.setPrivate({ tab, private: !row.private }, ctx),
						)
					}
				>
					<LockIcon />
					{t("privateMode")}
				</button>
				{agent ? (
					<button
						type="button"
						className={styles.primary}
						ref={takeOver}
						onClick={() => overlap((ctx) => browser.takeControl({ tab }, ctx))}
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
							leave();
							initiated.current = true;
							setConfirm(row);
						}}
					>
						{t("handOff")}
					</button>
				)}
			</footer>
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
