import {
	CloseSmallIcon,
	KeyboardArrowDownIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { BrowserTab, FindResult } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

export function FindBar({
	browser,
	row,
	close,
}: {
	browser: BrowserAccess;
	row: BrowserTab;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(browser);
	const { tab, documentRev, epoch } = row;
	const [query, setQuery] = useState("");
	const [index, setIndex] = useState(0);
	const [answer, setAnswer] = useState<FindResult>();
	const [error, setError] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const searched = useRef(false);
	useEffect(() => {
		input.current?.focus();
		return () => {
			if (searched.current)
				void overlap((ctx) =>
					browser.find({ tab, documentRev, epoch, query: "", index: 0 }, ctx),
				);
		};
	}, [tab, documentRev, epoch, overlap, browser]);
	useEffect(() => {
		if (!query && !searched.current) return;
		let stale = false;
		const timer = setTimeout(
			() => {
				searched.current = !!query;
				void overlap((ctx) =>
					browser.find({ tab, documentRev, epoch, query, index }, ctx),
				).then((result) => {
					if (stale) return;
					setAnswer(result.kind === "done" ? result.value : undefined);
					setError(result.kind === "failed" ? result.error : "");
				});
			},
			query && index === 0 ? 120 : 0,
		);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	}, [query, index, tab, documentRev, epoch, overlap, browser]);
	const move = (delta: number) => {
		if (answer?.total) setIndex((i) => i + delta);
	};
	return (
		<div className={styles.findBar} data-browser-find="">
			<input
				ref={input}
				aria-label={t("find")}
				placeholder={t("findHere")}
				value={query}
				maxLength={256}
				autoComplete="off"
				spellCheck={false}
				onChange={(event) => {
					setQuery(event.target.value);
					setIndex(0);
					setAnswer(undefined);
					setError("");
				}}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.key !== "Enter") return;
					event.preventDefault();
					event.stopPropagation();
					move(event.shiftKey ? -1 : 1);
				}}
			/>
			<output
				title={error || (answer?.truncated ? t("findLimited") : undefined)}
			>
				{error ||
					(query &&
						answer &&
						(answer.total
							? `${answer.index + 1}/${answer.total}${answer.truncated ? "+" : ""}`
							: t(answer.truncated ? "findLimited" : "noMatches")))}
			</output>
			<button
				type="button"
				aria-label={t("previous")}
				title={t("previous")}
				disabled={!answer?.total}
				className={styles.forward}
				onClick={() => move(-1)}
			>
				<KeyboardArrowDownIcon />
			</button>
			<button
				type="button"
				aria-label={t("next")}
				title={t("next")}
				disabled={!answer?.total}
				onClick={() => move(1)}
			>
				<KeyboardArrowDownIcon />
			</button>
			<button
				type="button"
				aria-label={t("close")}
				title={t("close")}
				onClick={close}
			>
				<CloseSmallIcon />
			</button>
		</div>
	);
}
