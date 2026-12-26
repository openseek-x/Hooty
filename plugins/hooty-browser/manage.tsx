import {
	CloseSmallIcon,
	RefreshIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { BrowserData, BrowserTab, ManageAction } from "./contract.ts";
import { type EnvironmentProps, Environments } from "./environments.tsx";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

const labels = {
	stop: ["stopProfile", "stopNote"],
	cache: ["clearCache", "cacheNote"],
	cookies: ["clearCookies", "cookiesNote"],
	sites: ["resetProfile", "resetNote"],
	history: ["clearHistory", "clearNote"],
	bookmarks: ["clearBookmarks", "clearBookmarksNote"],
	tasks: ["stopTasks", "stopTasksNote"],
	downloads: ["removeAll", "removeAllNote"],
	view: ["watchDevice", "watchNote"],
	control: ["controlDevice", "controlNote"],
} as const;
type Intent = ManageAction | "view" | "control";
export function Manage({
	connect,
	environments,
	browser,
	row,
	close,
}: {
	browser: BrowserAccess;
	environments: Omit<EnvironmentProps, "browser">;
	connect?: () => void;
	row?: BrowserTab;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const { run, overlap, pending, error } = useAction(browser);
	const [refresh, update] = useState(0);
	const [data, show] = useState<BrowserData>();
	const [code, change] = useState("");
	const [intent, ask] = useState<Intent>();
	const [done, finish] = useState(false);
	const revision = `${row?.tab}/${row?.epoch}/${row?.documentRev}`;
	useEffect(() => {
		let active = true;
		void overlap((ctx) => browser.data({}, ctx)).then((result) => {
			if (active && result.kind === "done") show(result.value);
		});
		return () => {
			active = false;
		};
	}, [browser, overlap, refresh]);
	const allow =
		!!row &&
		!row.private &&
		!row.remote &&
		!!row.origin &&
		!row.loading &&
		!row.review &&
		!row.dialog &&
		!row.fileChooser;
	function action(name: Intent, disabled = false) {
		return (
			<button
				type="button"
				data-browser-action={name}
				disabled={pending || disabled}
				onClick={() => {
					finish(false);
					ask(name);
				}}
			>
				{t(labels[name][0])}
			</button>
		);
	}
	async function apply(which: Intent) {
		if (which === "view" || which === "control") {
			if (!allow) return;
			const result = await run((ctx) =>
				browser.shareTab(
					{
						tab: row.tab,
						documentRev: row.documentRev,
						epoch: row.epoch,
						mode: which,
						code,
					},
					ctx,
				),
			);
			if (result.kind === "done") close();
			return;
		}
		const result = await run((ctx) => browser.manage({ action: which }, ctx));
		if (result.kind === "done") {
			ask(undefined);
			finish(true);
			update((n) => n + 1);
		}
	}
	return (
		<div data-browser-manage="" className={styles.manage} key={revision}>
			<header className={styles.bar}>
				<strong>{t("manage")}</strong>
				<button
					type="button"
					aria-label={t("reload")}
					disabled={pending}
					onClick={() => {
						update((n) => n + 1);
						environments.refresh();
					}}
				>
					<RefreshIcon />
				</button>
				<button
					type="button"
					data-drawer-close=""
					aria-label={t("close")}
					onClick={close}
				>
					<CloseSmallIcon />
				</button>
			</header>
			{error && (
				<output className={styles.warning} role="alert">
					{error}
				</output>
			)}
			{done && <output>{t("managed")}</output>}
			{intent ? (
				<section>
					<strong>{t(labels[intent][0])}</strong>
					{(intent === "view" || intent === "control") && (
						<p>
							<bdi>{row?.origin}</bdi> · {code}
						</p>
					)}
					<p>{t(labels[intent][1])}</p>
					<button
						type="button"
						disabled={pending}
						onClick={() => ask(undefined)}
					>
						{t("dialogCancel")}
					</button>
					<button
						type="button"
						disabled={pending}
						className={styles.primary}
						data-confirm-manage=""
						onClick={() => apply(intent)}
					>
						{t(labels[intent][0])}
					</button>
				</section>
			) : (
				<>
					<Environments browser={browser} {...environments} />
					{connect && (
						<section>
							<strong>{t("chromeTitle")}</strong>
							<p>{t("chromeNote")}</p>
							<button type="button" data-chrome-open="" onClick={connect}>
								{t("chromeConnect")}
							</button>
						</section>
					)}
					{row && (
						<section>
							<strong>{t("remoteTitle")}</strong>
							<p>
								{t(
									allow
										? "enterCode"
										: row.remote
											? "sharingNow"
											: "shareBlocked",
								)}
							</p>
							{allow && (
								<>
									<bdi>{row.origin}</bdi>
									<input
										aria-label={t("pairCode")}
										value={code}
										autoComplete="off"
										inputMode="numeric"
										maxLength={8}
										placeholder={t("pairCode")}
										onChange={(e) =>
											change(e.currentTarget.value.replace(/\D/g, ""))
										}
									/>
									{action("view", code.length !== 8)}
									{action("control", code.length !== 8)}
								</>
							)}
							{row.remote && <StopSharing browser={browser} row={row} />}
						</section>
					)}
					{data ? (
						<>
							<section>
								<strong>
									{t("personal")} · {(data.bytes / 1048576).toFixed(1)} MiB
								</strong>
								<p>
									{t(data.personal ? "profileOn" : "profileOff")} ·{" "}
									{t("activeTabs")} {data.tabs}{" "}
									{data.version && `· ${data.version}`}
								</p>
								{data.exits > 0 && (
									<p>
										{t("crashes")} {data.exits}
									</p>
								)}
								{action("cache", !data.tabs)}
								{action("cookies", !data.tabs)}
								{action("stop", !data.personal)}
								{action("sites")}
							</section>
							<section>
								<strong>
									{t("personal")} · {t("history")} {data.history} ·{" "}
									{t("bookmarks")} {data.bookmarks}
								</strong>
								<p>{t("localData")}</p>
								{action("history", !data.history)}
								{action("bookmarks", !data.bookmarks)}
							</section>
							<section>
								<strong>{t("sessionData")}</strong>
								<p>
									{t("task")} {data.temporary} · {t("downloads")}{" "}
									{data.downloads}
								</p>
								{action("tasks", !data.temporary)}
								{action("downloads", !data.downloads)}
							</section>
						</>
					) : (
						<p>{t("loading")}</p>
					)}
				</>
			)}
		</div>
	);
}
export function StopSharing({
	browser,
	row,
}: {
	browser: BrowserAccess;
	row: BrowserTab;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(browser);
	return (
		<button
			type="button"
			className={styles.primary}
			onClick={() =>
				overlap((ctx) =>
					browser.shareTab(
						{
							tab: row.tab,
							epoch: row.epoch,
							documentRev: row.documentRev,
							mode: "off",
						},
						ctx,
					),
				)
			}
		>
			{t("stopSharing")}
		</button>
	);
}
