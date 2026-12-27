import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { PageReply, PageStamp } from "./host/page-actions.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";

export type PageTools = {
	menu: (x: number, y: number, left: number, top: number) => void;
	print: () => void;
	receive: (msg: PageReply) => void;
};
type Popup = PageReply & { left: number; top: number; waiting: boolean };
type PrintBridge = {
	hootyHost?: { printPage?: (pdf: string) => Promise<boolean> };
};

// Never reuse a request ID across navigation, resize or an epoch change.
let sequence = 0;
export function PageMenu({
	tools,
	stamp,
	origin,
	send,
	focus,
	open,
}: {
	tools: RefObject<PageTools | undefined>;
	stamp: PageStamp;
	origin: string;
	send: (message: unknown) => void;
	focus: () => void;
	open: (url: string) => void;
}) {
	const { t } = useMessages(messages);
	const [popup, set] = useState<Popup>();
	const card = useRef<HTMLDivElement>(null);
	const request = useRef(0);
	const cancel = () => {
		request.current++;
		set(undefined);
		focus();
	};
	function show(type: "menu" | "pdf", x = 0, y = 0, left = 0, top = 0) {
		const id = ++sequence;
		request.current = id;
		set({ id, type, left, top, waiting: true });
		send(
			type === "menu" ? { type, id, x, y, ...stamp } : { type, id, ...stamp },
		);
	}
	const print = () => show("pdf");
	useLayoutEffect(() => {
		tools.current = {
			menu: (...args) => show("menu", ...args),
			print,
			receive: (msg) =>
				set((old) =>
					old?.id === msg.id && old.type === msg.type
						? { ...old, ...msg, waiting: false }
						: old,
				),
		};
		return () => {
			tools.current = undefined;
		};
	});
	const id = popup?.id;
	const onEscape = useEffectEvent(cancel);
	useEffect(() => {
		if (!id) return;
		card.current?.querySelector("button")?.focus({ preventScroll: true });
		const dismiss = (e: PointerEvent) => {
			if (!card.current?.contains(e.target as Node)) set(undefined);
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				e.preventDefault();
				onEscape();
			}
		};
		document.addEventListener("pointerdown", dismiss, true);
		document.addEventListener("keydown", key, true);
		const timer = setTimeout(
			() =>
				set((old) =>
					old?.id === id && old.waiting
						? { ...old, failed: true, waiting: false }
						: old,
				),
			22000,
		);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("pointerdown", dismiss, true);
			document.removeEventListener("keydown", key, true);
		};
	}, [id]);
	if (!popup) return null;
	const failed = () =>
		set((old) =>
			old && old.id === id ? { ...old, failed: true, waiting: false } : old,
		);
	const copy = (value: string) => {
		if (!navigator.clipboard) return failed();
		void navigator.clipboard.writeText(value).then(() => {
			if (request.current === id) cancel();
		}, failed);
	};
	if (popup.type === "menu")
		return (
			<div
				ref={card}
				className={styles.pageMenu}
				data-page-menu=""
				style={{
					left: `clamp(0px, ${popup.left}px, 100% - 202px)`,
					top: `clamp(0px, ${popup.top}px, 100% - 186px)`,
				}}
			>
				{popup.link && (
					<>
						<button
							type="button"
							data-context-link=""
							onClick={() => {
								cancel();
								if (popup.link) open(popup.link);
							}}
						>
							{t("openLinkTab")}
						</button>
						<button type="button" onClick={() => copy(popup.link ?? "")}>
							{t("copyLink")}
						</button>
					</>
				)}
				{popup.text && (
					<button
						type="button"
						data-context-copy=""
						onClick={() => copy(popup.text ?? "")}
					>
						{t("copySelection")}
					</button>
				)}
				<button
					type="button"
					data-context-select=""
					onClick={() => {
						cancel();
						send({
							type: "input",
							epoch: stamp.epoch,
							width: stamp.width,
							height: stamp.height,
							event: { kind: "key", key: "a", code: "KeyA", modifiers: 4 },
						});
					}}
				>
					{t("selectAll")}
				</button>
				<button type="button" data-context-print="" onClick={print}>
					{t("printPage")}…
				</button>
				{popup.failed && <output role="alert">{t("pageActionFailed")}</output>}
			</div>
		);
	const native = (window as Window & PrintBridge).hootyHost?.printPage;
	const pdf = popup.pdf;
	function save() {
		if (!pdf) return;
		const link = document.createElement("a");
		const url = URL.createObjectURL(
			new Blob([Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0))], {
				type: "application/pdf",
			}),
		);
		link.href = url;
		link.download = "page.pdf";
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 30000);
		cancel();
	}
	return (
		<div className={styles.printShade}>
			<div
				ref={card}
				role="dialog"
				aria-label={t("printPage")}
				className={styles.printCard}
				data-page-print=""
			>
				<strong>{t("printPage")}</strong>
				<p>
					<bdi>{origin}</bdi>
				</p>
				<output>
					{t(
						popup.waiting
							? "printPreparing"
							: popup.failed
								? "pageActionFailed"
								: native
									? "printNote"
									: "printPdfNote",
					)}
				</output>
				<div>
					<button type="button" onClick={cancel}>
						{t("dialogCancel")}
					</button>
					{pdf && (
						<button
							type="button"
							data-save-pdf=""
							className={native ? undefined : styles.primary}
							onClick={save}
						>
							{t("savePdf")}
						</button>
					)}
					{native && pdf && (
						<button
							type="button"
							data-system-print=""
							className={styles.primary}
							onClick={async () => {
								try {
									if (await native(pdf)) {
										if (request.current === id) cancel();
									} else failed();
								} catch {
									failed();
								}
							}}
						>
							{t("systemPrint")}…
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
