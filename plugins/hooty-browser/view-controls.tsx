import {
	AddIcon,
	OpenInFullIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { addressTarget, ENGINES, type Engine } from "./address.ts";
import type { TabId } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";

export function SearchHint({
	text,
	submit = true,
	engine,
	choose,
}: {
	text?: string;
	submit?: boolean;
	engine: Engine;
	choose: (value: Engine) => void;
}) {
	const { t } = useMessages(messages);
	if (!text?.trim()) return null;
	const target = addressTarget(text, engine);
	if (!target)
		return <output className={styles.searchHint}>{t("invalidSearch")}</output>;
	if (target.kind !== "search") return null;
	return (
		<div className={styles.searchHint} data-search-hint="">
			<label>
				{t("searchUsing")}{" "}
				<select
					aria-label={t("searchUsing")}
					value={engine}
					onChange={(e) => choose(e.target.value as Engine)}
				>
					{Object.keys(ENGINES).map((name) => (
						<option key={name}>{name}</option>
					))}
				</select>
			</label>
			{submit && <button type="submit">{t("searchNow")} ↵</button>}
		</div>
	);
}
const steps = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
export function useView(tab?: TabId) {
	const active = !!tab;
	const area = useRef<HTMLElement>(null);
	const [zooms, set] = useState<Record<string, number>>({});
	const [full, fullscreen] = useState(false);
	const zoom = tab ? (zooms[tab] ?? 100) : 100;
	const change = (by: number) => {
		if (!tab) return;
		set((before) => ({
			...before,
			[tab]:
				by === 0
					? 100
					: steps[
							Math.max(
								0,
								Math.min(
									steps.length - 1,
									steps.indexOf(before[tab] ?? 100) + by,
								),
							)
						],
		}));
	};
	useEffect(() => {
		const pane = area.current;
		if (!pane) return;
		if (!active) {
			if (document.fullscreenElement === pane)
				void document.exitFullscreen().catch(() => {});
			if (pane.matches(":popover-open")) {
				pane.hidePopover();
				pane.removeAttribute("popover");
			}
			fullscreen(false);
			return;
		}
		const update = () =>
			fullscreen(
				document.fullscreenElement === pane || pane.matches(":popover-open"),
			);
		document.addEventListener("fullscreenchange", update);
		pane.addEventListener("toggle", update);
		return () => {
			document.removeEventListener("fullscreenchange", update);
			pane.removeEventListener("toggle", update);
		};
	}, [active]);
	const toggle = async () => {
		const pane = area.current;
		if (!pane) return;
		if (document.fullscreenElement === pane) {
			await document.exitFullscreen();
			return;
		}
		if (pane.matches(":popover-open")) {
			pane.hidePopover();
			pane.removeAttribute("popover");
			fullscreen(false);
			return;
		}
		// Embedded shells may disallow native fullscreen. A top-layer popover escapes the split pane without moving
		// or remounting the canvas. In either mode the toolbar, site, approvals and take-over button stay visible.
		if (document.fullscreenEnabled && pane.requestFullscreen) {
			try {
				await pane.requestFullscreen();
				return;
			} catch {
				/* use the window */
			}
		}
		pane.setAttribute("popover", "manual");
		pane.showPopover();
		fullscreen(true);
	};
	return { area, zoom, full, toggle, change };
}
export function ViewControls({
	view,
	disabled,
}: {
	view: ReturnType<typeof useView>;
	disabled: boolean;
}) {
	const { t } = useMessages(messages);
	const { zoom, full, change, toggle } = view;
	return (
		<div className={styles.viewControls} data-view-controls="">
			<button
				type="button"
				data-zoom-out=""
				disabled={disabled || zoom === steps[0]}
				aria-label={t("zoomOut")}
				title={t("zoomOut")}
				onClick={() => change(-1)}
			>
				−
			</button>
			<button
				type="button"
				data-zoom-reset=""
				disabled={disabled}
				title={t("zoomReset")}
				aria-label={t("zoomReset")}
				onClick={() => change(0)}
			>
				{zoom}%
			</button>
			<button
				type="button"
				data-zoom-in=""
				disabled={disabled || zoom === steps.at(-1)}
				aria-label={t("zoomIn")}
				title={t("zoomIn")}
				onClick={() => change(1)}
			>
				<AddIcon />
			</button>
			<button
				type="button"
				data-browser-fullscreen=""
				aria-pressed={full}
				aria-label={t(full ? "exitFull" : "fullScreen")}
				title={t(full ? "exitFull" : "fullScreen")}
				onClick={toggle}
			>
				{full ? (
					<svg
						viewBox="0 0 24 24"
						aria-hidden="true"
						stroke="currentColor"
						strokeWidth="2"
						fill="none"
					>
						<path d="M15 3v6h6M15 9l7-7M3 15h6v6M9 15l-7 7" />
					</svg>
				) : (
					<OpenInFullIcon />
				)}
			</button>
		</div>
	);
}
