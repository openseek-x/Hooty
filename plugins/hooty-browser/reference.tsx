import {
	CloseSmallIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BrowserTab, Rect, Reference as Snapshot } from "./contract.ts";
import { addToDraft } from "./draft.tsx";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import {
	bounds,
	type Mark,
	paintMarks,
	picked,
	position,
	sourceCanvas,
} from "./selection.ts";
import type { BrowserAccess } from "./stream.ts";

type Props = {
	session: string;
	conversation: string;
	browser: BrowserAccess;
	row: BrowserTab;
	close: () => void;
	done: () => void;
};
export function ReferencePanel(props: Props) {
	const { t } = useMessages(messages);
	const [region, select] = useState(true);
	const [refresh, reload] = useState(0);
	return (
		<div
			className={`${styles.drawer} ${styles.reference}`}
			data-reference-panel=""
		>
			<div className={styles.bar}>
				<button
					type="button"
					data-reference-region=""
					aria-pressed={region}
					onClick={() => select(true)}
				>
					{t("selectRegion")}
				</button>
				<button
					type="button"
					data-reference-page=""
					aria-pressed={!region}
					onClick={() => select(false)}
				>
					{t("citePage")}
				</button>
				<button type="button" onClick={() => reload((n) => n + 1)}>
					{t("reload")}
				</button>
				<button
					type="button"
					data-drawer-close=""
					aria-label={t("close")}
					onClick={props.close}
				>
					<CloseSmallIcon />
				</button>
			</div>
			<Preview {...props} key={`${region}/${refresh}`} region={region} />
		</div>
	);
}
function Preview({
	session,
	conversation,
	browser,
	row,
	done,
	region,
}: Props & { region: boolean }) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(browser);
	const {
		tab,
		epoch,
		documentRev,
		viewportWidth: width,
		viewportHeight: height,
	} = row;
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [source, setSource] = useState<HTMLCanvasElement>();
	const [error, fail] = useState("");
	const [busy, setBusy] = useState(false);
	const [area, setArea] = useState<Rect>();
	const [text, edit] = useState("");
	const [question, ask] = useState("");
	const [include, attach] = useState(false);
	const [tool, setTool] = useState<Mark["kind"]>("box");
	const [marks, setMarks] = useState<Mark[]>([]);
	const [pending, drag] = useState<Mark>();
	const canvas = useRef<HTMLCanvasElement>(null);
	const alive = useRef(false);
	useLayoutEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);
	useEffect(() => {
		let active = true;
		void overlap((ctx) =>
			browser.reference(
				{ tab, epoch, documentRev, width, height, region },
				ctx,
			),
		)
			.then(async (result) => {
				if (!active) return;
				if (result.kind !== "done") return fail(t("referenceDenied"));
				const data = result.value;
				const image = await sourceCanvas(data);
				if (!active) return;
				setSource(image);
				setSnapshot(data);
				edit(data.text);
			})
			.catch(() => {
				if (active) fail(t("referenceDenied"));
			});
		return () => {
			active = false;
		};
	}, [tab, epoch, documentRev, width, height, region, overlap, browser, t]);
	useLayoutEffect(() => {
		if (canvas.current && source)
			paintMarks(canvas.current, source, area, marks, pending);
	}, [area, marks, pending, source]);
	if (!snapshot)
		return (
			<output data-refused={error ? "" : undefined}>
				{error || t("loading")}
			</output>
		);
	const ready = !region || !!area;
	async function insert() {
		if (!snapshot || busy || pending) return;
		fail("");
		setBusy(true);
		try {
			let image: File | undefined;
			if (include && area && canvas.current) {
				const target = canvas.current;
				const blob = await new Promise<Blob | null>((resolve) =>
					target.toBlob(resolve, "image/jpeg", 0.92),
				);
				if (!blob || blob.size > 4 * 1024 * 1024) return fail(t("tooLarge"));
				image = new File([blob], `Hooty-${snapshot.at}.jpg`, {
					type: "image/jpeg",
				});
			}
			if (!alive.current) return;
			const valid = await overlap((ctx) =>
				browser.checkReference(
					{ tab, epoch, documentRev, width, height, region },
					ctx,
				),
			);
			if (!alive.current) return;
			if (valid.kind !== "done") return fail(t("referenceDenied"));
			const scope = t(region ? "selectRegion" : "citePage");
			const label = `${scope} · ${new URL(snapshot.origin).host}`;
			const citation = [
				t("untrustedQuote"),
				`${scope} · ${snapshot.origin} · ${new Date(snapshot.at).toISOString()}`,
				snapshot.title,
				text.replace(/[\u202a-\u202e\u2066-\u2069]/gu, "").trim(),
			]
				.filter(Boolean)
				.join("\n");
			const result = addToDraft(session, conversation, {
				label,
				text: citation,
				question: question.trim(),
				image,
			});
			if (result !== "done") return fail(t(result));
			done();
		} catch {
			if (alive.current) fail(t("noDraft"));
		} finally {
			if (alive.current) setBusy(false);
		}
	}
	return (
		<fieldset className={styles.preview} disabled={busy}>
			<div className={styles.source}>
				<strong>{snapshot.title || snapshot.origin}</strong>
				<bdi dir="ltr">
					{snapshot.origin} · {new Date(snapshot.at).toLocaleTimeString()}
				</bdi>
			</div>
			{source && (
				<>
					<p>
						{t(!area ? "drawRegion" : include ? "drawMark" : "chosenRegion")}
					</p>
					<canvas
						ref={canvas}
						data-reference-canvas=""
						data-selected={!!area}
						aria-label={t("selectRegion")}
						onPointerDown={(e) => {
							if (
								busy ||
								!e.isPrimary ||
								e.button !== 0 ||
								(area && !include) ||
								marks.length >= 24
							)
								return;
							const c = e.currentTarget;
							const from = position(c, e.clientX, e.clientY);
							c.setPointerCapture(e.pointerId);
							drag({ from, to: from, kind: area ? tool : "box" });
						}}
						onPointerMove={(e) => {
							if (!pending || !e.currentTarget.hasPointerCapture(e.pointerId))
								return;
							drag({
								...pending,
								to: position(e.currentTarget, e.clientX, e.clientY),
							});
						}}
						onPointerCancel={() => drag(undefined)}
						onPointerUp={(e) => {
							if (!pending || !e.currentTarget.hasPointerCapture(e.pointerId))
								return;
							const mark = {
								...pending,
								to: position(e.currentTarget, e.clientX, e.clientY),
							};
							const r = bounds(mark);
							drag(undefined);
							if (!area) {
								if (r.width < 6 || r.height < 6) return;
								setArea(r);
								edit(picked(snapshot, r));
							} else if (Math.max(r.width, r.height) > 4)
								setMarks([...marks, mark]);
						}}
					/>
					{area && (
						<div className={styles.markTools}>
							<button
								type="button"
								data-reference-again=""
								onClick={() => {
									setArea(undefined);
									edit("");
									setMarks([]);
									attach(false);
								}}
							>
								{t("reselect")}
							</button>
							<label>
								<input
									type="checkbox"
									data-include-image=""
									checked={include}
									onChange={(e) => {
										attach(e.target.checked);
										if (!e.target.checked) setMarks([]);
									}}
								/>
								{t("includeImage")}
							</label>
							{include && (
								<>
									<button
										type="button"
										data-mark-box=""
										aria-pressed={tool === "box"}
										onClick={() => setTool("box")}
									>
										{t("markBox")}
									</button>
									<button
										type="button"
										data-mark-arrow=""
										aria-pressed={tool === "arrow"}
										onClick={() => setTool("arrow")}
									>
										{t("markArrow")}
									</button>
									<button
										type="button"
										data-mark-undo={marks.length}
										disabled={!marks.length}
										onClick={() => setMarks((m) => m.slice(0, -1))}
									>
										{t("undoMark")}
									</button>
								</>
							)}
						</div>
					)}
				</>
			)}
			{ready && (
				<>
					<label>
						{t("excerpt")} · {text.length}
						{snapshot.truncated && ` · ${t("referenceCut")}`}
						<textarea
							data-reference-text=""
							rows={region ? 3 : 8}
							maxLength={12000}
							value={text}
							placeholder={t("noSelectionText")}
							onChange={(e) => edit(e.target.value)}
						/>
					</label>
					<textarea
						data-reference-question=""
						rows={2}
						aria-label={t("yourQuestion")}
						placeholder={t("yourQuestion")}
						value={question}
						onChange={(e) => ask(e.target.value)}
						maxLength={2000}
					/>
					<p>{t("draftNote")}</p>
					{include && <p>{t("uploadNote")}</p>}
					{error && <p role="alert">{error}</p>}
					<button
						type="button"
						className={styles.primary}
						data-ask-hooty=""
						disabled={busy || !!pending || (!text.trim() && !include)}
						onClick={() => void insert()}
					>
						{t("askDraft")}
					</button>
				</>
			)}
		</fieldset>
	);
}
