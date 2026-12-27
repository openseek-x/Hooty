import {
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseSmallIcon,
	ConfirmSheet,
	HistoryIcon,
	PublicIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	type BrowserTab,
	LIBRARY_PAGE_SIZE,
	type LibraryKind,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { BookmarkState, type BrowserScope, SavedPages } from "./own-pages.ts";
import styles from "./pane.module.css";
import { canSaveAddress } from "./saved-url.ts";
import type { BrowserAccess } from "./stream.ts";

type Props = { browser: BrowserAccess; scope: BrowserScope };
const SAVED = ["saved"] as const;
const PAGE = ["page"] as const;

function Star({ filled = false }: { filled?: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill={filled ? "currentColor" : "none"}
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinejoin="round"
		>
			<path d="M12 2.6 15 9l7 .9-5.1 4.9 1.3 6.8L12 18.3l-6.2 3.3 1.3-6.8L2 9.9 9 9Z" />
		</svg>
	);
}

export function Bookmark({ row, browser, scope }: Props & { row: BrowserTab }) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(browser);
	const { tab, documentRev, url } = row;
	const environment = row.profile === "named" ? row.profileId : undefined;
	const enabled =
		(row.profile === "personal" || row.profile === "named") &&
		!row.private &&
		!row.loading &&
		!row.error &&
		canSaveAddress(url);
	const hold = useHeld(
		BookmarkState,
		enabled ? { ...scope, url, environment: environment ?? "" } : undefined,
		SAVED,
	);
	const saved = hold.kind === "ready" && hold.held.data.saved;
	const title =
		error ??
		(!enabled
			? t("notSaveable")
			: hold.kind === "failed"
				? hold.error
				: hold.kind === "unavailable"
					? (hold.why ?? t("noBrowser"))
					: hold.kind === "loading"
						? t("loading")
						: t(saved ? "removeBookmark" : "addBookmark"));
	return (
		<button
			type="button"
			data-browser-star=""
			title={title}
			aria-label={title}
			aria-pressed={saved}
			disabled={hold.kind !== "ready" || pending}
			onClick={() =>
				run((ctx) =>
					browser.bookmark({ tab, url, documentRev, on: !saved }, ctx),
				)
			}
		>
			<Star filled={saved} />
		</button>
	);
}

export function Library({
	environment,
	browser,
	scope,
	open,
	beforeConfirm,
	close,
}: Props & {
	environment?: string;
	open: (url: string) => void;
	beforeConfirm?: () => void;
	close?: () => void;
}) {
	const { t } = useMessages(messages);
	const [kind, switchKind] = useState<LibraryKind>("history");
	const [query, filter] = useState("");
	const [offset, page] = useState(0);
	const [confirm, ask] = useState(false);
	const { run, error, pending } = useAction(browser);
	const [settled, settle] = useState("");
	// 只延迟输入，不保留前一次查询的结果。清空输入时立即回到全部条目。
	useEffect(() => {
		if (!query) return;
		const timer = setTimeout(() => settle(query), 120);
		return () => clearTimeout(timer);
	}, [query]);
	const hold = useHeld(
		SavedPages,
		!query || query === settled
			? { ...scope, kind, query, offset, environment: environment ?? "" }
			: undefined,
		PAGE,
	);
	const data = hold.kind === "ready" ? hold.held.data.page : undefined;
	const problem =
		hold.kind === "failed"
			? hold.error
			: hold.kind === "unavailable"
				? (hold.why ?? t("noBrowser"))
				: error;
	const history = kind === "history";
	const showFilter = !!(query || offset || data?.entries.length || data?.more);
	return (
		<div className={styles.library} data-browser-library={kind}>
			<div className={styles.libraryTop}>
				{(["history", "bookmarks"] as const).map((key) => (
					<button
						type="button"
						key={key}
						data-library-section={key}
						aria-pressed={kind === key}
						onClick={() => {
							if (kind === key) return;
							switchKind(key);
							filter("");
							page(0);
						}}
					>
						{key === "history" ? <HistoryIcon /> : <Star />}
						{t(key)}
					</button>
				))}
				{close && (
					<button
						className={styles.dismiss}
						data-drawer-close=""
						aria-label={t("close")}
						type="button"
						onClick={close}
					>
						<CloseSmallIcon />
					</button>
				)}
			</div>
			{showFilter && (
				<input
					type="search"
					value={query}
					maxLength={200}
					aria-label={t("filterPages")}
					placeholder={t("filterPages")}
					autoComplete="off"
					onChange={(e) => {
						filter(e.target.value);
						page(0);
					}}
				/>
			)}
			{problem && <output className={styles.warning}>{problem}</output>}
			<div
				className={styles.entries}
				aria-busy={pending || hold.kind === "loading"}
			>
				{data && offset === 0 && data.entries.length === 0 && (
					<p>
						{t(
							query ? "noMatches" : history ? "emptyHistory" : "emptyBookmarks",
						)}
					</p>
				)}
				{data?.entries.map((item) => (
					<div key={item.url} className={styles.entry}>
						<button
							type="button"
							data-library-open=""
							dir="ltr"
							title={`${t("openNew")} · ${item.url}`}
							onClick={() => open(item.url)}
						>
							<PublicIcon />
							<span>
								<bdi>{item.title || new URL(item.url).host}</bdi>
								<small>{item.url}</small>
							</span>
							{history && (
								<time
									dateTime={new Date(item.at).toISOString()}
									title={new Date(item.at).toLocaleString()}
								>
									{new Date(item.at).toLocaleDateString(undefined, {
										month: "short",
										day: "numeric",
									})}
								</time>
							)}
						</button>
						<button
							type="button"
							data-library-remove=""
							disabled={pending}
							title={t(history ? "removeEntry" : "removeBookmark")}
							aria-label={`${t(history ? "removeEntry" : "removeBookmark")} ${item.url}`}
							onClick={() =>
								run((ctx) =>
									browser.forget({ kind, url: item.url, environment }, ctx),
								)
							}
						>
							<CloseSmallIcon />
						</button>
					</div>
				))}
				{data && (data.more || offset > 0) && (
					<div className={styles.pages}>
						<button
							type="button"
							disabled={!offset || pending}
							onClick={() => page(offset - LIBRARY_PAGE_SIZE)}
						>
							<ChevronLeftIcon />
							{t("newer")}
						</button>
						<button
							type="button"
							data-library-older=""
							disabled={!data.more || pending}
							onClick={() => page(offset + LIBRARY_PAGE_SIZE)}
						>
							{t("older")}
							<ChevronRightIcon />
						</button>
					</div>
				)}
			</div>
			{history && data && (
				<div className={styles.libraryBottom}>
					<label>
						<input
							type="checkbox"
							checked={data.remember}
							disabled={pending}
							onChange={(e) => {
								const on = e.currentTarget.checked;
								void run((ctx) => browser.remember({ on, environment }, ctx));
							}}
						/>
						{t("remember")}
					</label>
					<button
						type="button"
						disabled={pending || (!query && !data.entries.length)}
						data-clear-history=""
						onClick={() => {
							beforeConfirm?.();
							ask(true);
						}}
					>
						{t("clearHistory")}
					</button>
				</div>
			)}
			{confirm && (
				<ConfirmSheet
					title={t("clearHistory")}
					text={t("clearNote")}
					act={t("clearHistory")}
					danger
					onClose={() => ask(false)}
					onConfirm={(ctx) => browser.clearHistory({ environment }, ctx)}
				/>
			)}
		</div>
	);
}
