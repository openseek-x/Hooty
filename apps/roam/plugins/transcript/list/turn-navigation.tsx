// Hooty: navigate committed questions, including ones the list stopped drawing. Only the list moves the transcript.
import { ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { contentOf, saidOf, textOf } from "../content.ts";
import { messages } from "../messages.ts";
import { plainText } from "../quote-text.ts";
import { type Row, scrollAnchor } from "../rows.ts";
import { useTranscript } from "../transcript-context.ts";
import { fromEnd } from "./edges.ts";
import type { Reveal } from "./plain-list.tsx";
import styles from "./turn-navigation.module.css";

type Turn = {
	at: number;
	question: Extract<Row, { kind: "user" }>;
	title: string;
	answer?: Extract<Row, { kind: "answer" }>;
};

function turnsOf(rows: readonly Row[]): Turn[] {
	const turns: Turn[] = [];
	let turn: Turn | undefined;
	for (const [at, row] of rows.entries()) {
		if (row.kind === "user") {
			turn = undefined;
			const { author, content } = saidOf(row.entry, contentOf(row.entry));
			if (row.entry.kind === ChatEntry.kind || (author && author.kind !== "person")) continue;
			turn = { at, question: row, title: textOf(content).trim().slice(0, 150) };
			turns.push(turn);
		} else if (row.kind === "gap" || (row.kind === "marker" && row.marks !== "compacted")) {
			turn = undefined;
		} else if (turn && row.kind === "answer" && row.final) {
			turn.answer = row;
		}
	}
	return turns;
}

type Props = {
	readonly rows: readonly Row[];
	readonly scroller: RefObject<HTMLElement | null>;
	readonly rowAt: (at: number) => HTMLElement | undefined;
	readonly onJump: (target: Reveal) => void;
};

/** The question at the list's reveal line. Undrawn questions precede all the drawn ones. */
function currentTurn(turns: Turn[], rowAt: Props["rowAt"], view: HTMLElement): number {
	if (fromEnd(view) <= 4) return Math.max(0, turns.length - 1);
	const line = view.getBoundingClientRect().top + view.clientHeight / 4 + 1;
	let low = 0;
	let high = turns.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		const element = rowAt(turns[mid]!.at);
		if (!element || element.getBoundingClientRect().top <= line) low = mid + 1;
		else high = mid;
	}
	return Math.max(0, low - 1);
}

export function TurnNavigation({ rows, scroller, rowAt, onJump }: Props) {
	const { t } = useMessages(messages);
	const { model, feed } = useTranscript();
	const { overlap } = useAction(feed);
	const earlier = useSyncExternalStore(model.subscribe, () => model.earlier());
	const turns = useMemo(() => turnsOf(rows), [rows]);
	const rail = useRef<HTMLDivElement>(null);
	const [current, setCurrent] = useState(-1);
	const [peek, setPeek] = useState<{ entry: number; y: number }>();
	const needed = turns.length >= 2 || earlier !== "start";

	useEffect(() => {
		const view = scroller.current;
		if (!view || !needed) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			const overflow = view.clientHeight > 0 && view.scrollHeight > view.clientHeight + 4;
			setCurrent(overflow ? currentTurn(turns, rowAt, view) : -1);
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};
		const resize = new ResizeObserver(schedule);
		resize.observe(view);
		resize.observe(view.firstElementChild!);
		view.addEventListener("scroll", schedule);
		schedule();
		return () => {
			cancelAnimationFrame(frame);
			view.removeEventListener("scroll", schedule);
			resize.disconnect();
		};
	}, [scroller, needed, turns, rowAt]);

	const active = turns[current];
	useLayoutEffect(() => {
		const list = rail.current;
		if (!list || !active) return;
		const center = () => {
			if (list.matches(":hover, :focus-within")) return;
			const mark = list.querySelector<HTMLElement>("[aria-current]")!;
			list.scrollTop = mark.offsetTop - (list.clientHeight - mark.offsetHeight) / 2;
		};
		// A narrow pane can reopen at the same turn with a different number of visible marks.
		const resize = new ResizeObserver(center);
		resize.observe(list);
		center();
		return () => resize.disconnect();
	}, [active]);

	if (!needed || current < 0) return null;
	const preview = peek && turns.find((turn) => turn.question.entry.id === peek.entry);
	const show = (button: HTMLElement | null) => {
		if (!button) return setPeek(undefined);
		const box = button.getBoundingClientRect();
		setPeek({
			entry: Number(button.dataset.turn),
			y: box.top + box.height / 2 - scroller.current!.getBoundingClientRect().top,
		});
	};
	const jump = (turn: Turn) => {
		let placed = false;
		setPeek(undefined);
		onJump({
			key: scrollAnchor(turn.question),
			visit: {
				entry: turn.question.entry.id,
				resume: true,
				isPlaced: () => placed,
				placed: () => {
					placed = true;
				},
			},
		});
	};
	return (
		<nav className={styles.navigation} aria-label={t("sessionView")} data-turn-navigation="">
			<div
				role="toolbar"
				aria-orientation="vertical"
				aria-label={t("sessionView")}
				className={styles.rail}
				ref={rail}
				onMouseLeave={() => setPeek(undefined)}
				onScroll={(event) => show(event.currentTarget.querySelector("[data-turn]:is(:hover, :focus-visible)"))}
				onBlur={() => setPeek(undefined)}
				onKeyDown={(event) => {
					if (event.key === "Escape") setPeek(undefined);
					if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
					event.preventDefault();
					const at = event.target as HTMLElement;
					const next = event.key === "ArrowDown" ? at.nextElementSibling : at.previousElementSibling;
					if (next instanceof HTMLButtonElement) next.focus();
				}}
			>
				{earlier !== "start" && (
					<button
						type="button"
						className={styles.earlier}
						disabled={earlier === "loading"}
						aria-label={t(earlier === "failed" ? "retry" : "loadEarlier")}
						title={t(earlier === "failed" ? "retry" : "loadEarlier")}
						onClick={() => (earlier === "failed" ? model.retryEarlier(overlap) : model.loadEarlier(overlap))}
					>
						…
					</button>
				)}
				{turns.map((turn, i) => {
					const { key, entry } = turn.question;
					return (
						<button
							key={key}
							type="button"
							className={styles.mark}
							data-turn={entry.id}
							aria-label={turn.title || t("images", 1)}
							aria-current={i === current ? "location" : undefined}
							tabIndex={i === current ? 0 : -1}
							onMouseEnter={(event) => show(event.currentTarget)}
							onMouseMove={(event) => {
								if (!peek) show(event.currentTarget);
							}}
							onFocus={(event) => show(event.currentTarget)}
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => jump(turn)}
						/>
					);
				})}
			</div>
			{preview && (
				<div className={styles.preview} data-turn-preview="" style={{ top: peek.y }}>
					<strong>{preview.title || t("images", 1)}</strong>
					{preview.answer && <span>{plainText(textOf(contentOf(preview.answer.entry)).slice(0, 500))}</span>}
				</div>
			)}
		</nav>
	);
}
