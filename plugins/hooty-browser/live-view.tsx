import type { ConnectionState } from "@earendil-works/pi-roam/v1";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { AgentTarget } from "./activity.tsx";
import type { BrowserTab, DownloadInfo } from "./contract.ts";
import { BrowserPane } from "./contract.web.ts";
import type { ActivityUpdate } from "./host/activity.ts";
import { messages } from "./messages.ts";
import { PageMenu, type PageTools } from "./page-menu.tsx";
import styles from "./pane.module.css";
import { type BrowserAccess, connect, painter } from "./stream.ts";
import { type MediaMode, type MediaStatus, VideoReceiver } from "./video.ts";
import {
	viewportScale as scaleFor,
	VIEWPORT_MAX_HEIGHT,
	VIEWPORT_MAX_WIDTH,
} from "./viewport.ts";
import { usePictureVisibility } from "./visibility.ts";

export function LiveView({
	open,
	activity,
	update,
	mode,
	retry,
	report,
	sound,
	covered,
	zoom,
	browser,
	row,
	downloads,
}: {
	open: (url: string) => void;
	activity?: ActivityUpdate;
	update: (value: ActivityUpdate | undefined) => void;
	mode: MediaMode;
	retry: number;
	report: (status: MediaStatus) => void;
	sound: RefObject<VideoReceiver | undefined>;
	covered: boolean;
	zoom: number;
	browser: BrowserAccess;
	row: BrowserTab;
	downloads: (items: DownloadInfo[]) => void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(browser);
	const side = useSessionSide();
	const { tab, epoch, holder, viewportWidth, viewportHeight, viewportScale } =
		row;
	const [state, setState] = useState<ConnectionState | "failed">("connecting");
	const [pixelRatio, setPixelRatio] = useState(
		() => window.devicePixelRatio || 1,
	);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState("");
	const area = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const afterPaint = useRef<(() => void) | undefined>(undefined);
	const visible = usePictureVisibility(area, covered);

	const tools = useRef<PageTools>(undefined);
	const connection = useRef<ReturnType<typeof connect>>(undefined);

	useLayoutEffect(() => {
		if (!canvas.current) return;
		const receiver = new VideoReceiver(
			canvas.current,
			(msg) => connection.current?.send(msg),
			report,
		);
		sound.current = receiver;
		const paint = painter(
			canvas.current,
			() => setReady(true),
			(seq) => {
				connection.current?.send({ type: "painted", seq });
				afterPaint.current?.();
			},
			() => !receiver.live,
		);
		const link = connect(browser, tab, overlap, {
			state: (state) => {
				if (state !== "connected") {
					receiver.stop();
					update(undefined);
					setReady(false);
					paint.reset();
				}
				setState(state);
			},
			activity: update,
			page: (msg) => tools.current?.receive(msg),
			popup: (id) => side?.open(BrowserPane, id),
			signal: (msg) => receiver.signal(msg),
			frame: paint.push,
			downloads,
			error: setError,
		});
		connection.current = link;
		return () => {
			receiver.stop();
			sound.current = undefined;
			connection.current = undefined;
			link.stop();
			paint.stop();
		};
	}, [browser, tab, overlap, downloads, report, sound, update, side]);
	useEffect(() => {
		if (state === "connected")
			connection.current?.send({ type: "visibility", visible });
	}, [visible, state]);
	const allowed =
		visible &&
		!!row.origin &&
		(row.profile === "personal" || row.profile === "named") &&
		!row.private &&
		!row.remote &&
		!row.review &&
		!row.loading &&
		!row.dialog &&
		!row.fileChooser &&
		holder === "user" &&
		state === "connected" &&
		ready;
	const lastAudioRequest = useRef(0);
	// 不可见时停止传输。文档、控制权或尺寸变化时，即使仍可见也要重建视频。
	const generation = allowed
		? [
				row.documentRev,
				epoch,
				viewportWidth,
				viewportHeight,
				viewportScale,
			].join(":")
		: undefined;
	useEffect(() => {
		const receiver = sound.current;
		if (!receiver || generation === undefined || mode === "jpeg") return;
		const timer = setTimeout(() => {
			// A gesture authorizes one detection attempt. Never reacquire sound on reconnect or resize.
			const capture = mode === "audio" && retry > lastAudioRequest.current;
			if (capture) lastAudioRequest.current = retry;
			receiver.start(capture);
		}, 600);
		return () => {
			clearTimeout(timer);
			receiver.stop();
		};
	}, [generation, mode, sound, retry]);

	// 显示器像素密度变化（窗口在不同屏幕间移动）时重新计算画面倍率。
	useEffect(() => {
		const update = () => setPixelRatio(window.devicePixelRatio || 1);
		const query = window.matchMedia(`(resolution: ${pixelRatio}dppx)`);
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, [pixelRatio]);
	useEffect(() => {
		const element = area.current;
		const surface = canvas.current;
		if (
			!visible ||
			!element ||
			!surface ||
			state !== "connected" ||
			holder !== "user"
		)
			return;
		type Size = { width: number; height: number; scale: number };
		let queued: Size | undefined;
		let requested: Size | undefined;
		const fits = (size: Size) =>
			surface.width === size.width * size.scale &&
			surface.height === size.height * size.scale;
		const send = (size: Size) => {
			requested = size;
			queued = undefined;
			connection.current?.send({ type: "resize", epoch, ...size });
		};

		// 先等当前尺寸真正画出来。若每帧都改 Chromium 视口，返回的图会一直因尺寸过期而被丢弃。
		afterPaint.current = () => {
			if (!requested || !fits(requested)) return;
			requested = undefined;
			if (queued) send(queued);
			else delete element.dataset.reflow;
		};
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width < 1 || height < 1) return;
			const w = Math.max(
				160,
				Math.min(VIEWPORT_MAX_WIDTH, Math.round((width * 100) / zoom)),
			);
			const h = Math.max(
				120,
				Math.min(VIEWPORT_MAX_HEIGHT, Math.round((height * 100) / zoom)),
			);
			queued = { width: w, height: h, scale: scaleFor(pixelRatio, w, h) };
			// 反向拖动经过当前画宽时，上一次调整的画面可能仍在途中。
			element.toggleAttribute(
				"data-reflow",
				surface.height === h * queued.scale,
			);
			if (!requested || fits(requested)) send(queued);
		});
		observer.observe(element);
		return () => {
			afterPaint.current = undefined;
			observer.disconnect();
			delete element.dataset.reflow;
		};
	}, [holder, epoch, state, zoom, visible, pixelRatio]);

	return (
		<div className={styles.live} ref={area} inert={covered}>
			<Surface
				tools={tools}
				local={
					visible &&
					!!row.origin &&
					!row.dialog &&
					!row.loading &&
					!row.remote &&
					!row.review &&
					!row.fileChooser
						? { open, origin: row.origin, rev: row.documentRev }
						: undefined
				}
				canvas={canvas}
				title={row.title}
				connection={connection}
				state={state}
				ready={ready}
				holder={holder}
				epoch={epoch}
				viewportWidth={viewportWidth}
				viewportHeight={viewportHeight}
				viewportScale={viewportScale}
			/>
			{visible &&
				state === "connected" &&
				ready &&
				activity?.target &&
				activity.steps.length > 0 && (
					<AgentTarget
						key={activity.target.id}
						row={row}
						target={activity.target}
						step={activity.steps[activity.steps.length - 1]}
					/>
				)}
			{(state !== "connected" || !ready) && (
				<output className={styles.cover}>
					{t(
						state === "failed"
							? "noBrowser"
							: state === "waiting"
								? "reconnecting"
								: "connecting",
					)}
				</output>
			)}
			{error && (
				<button
					type="button"
					className={styles.alert}
					onClick={() => setError("")}
				>
					{error}
				</button>
			)}
		</div>
	);
}

function modifiersOf(
	event: Pick<MouseEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
) {
	return (
		Number(event.altKey) |
		(2 * Number(event.ctrlKey)) |
		(4 * Number(event.metaKey)) |
		(8 * Number(event.shiftKey))
	);
}
export function Surface({
	tools,
	local,
	canvas,
	title,
	connection,
	state,
	ready,
	holder,
	epoch,
	viewportWidth,
	viewportHeight,
	viewportScale,
}: {
	tools?: RefObject<PageTools | undefined>;
	local?: { open: (url: string) => void; origin: string; rev: number };
	canvas: RefObject<HTMLCanvasElement | null>;
	title: string;
	connection: RefObject<{ send: (event: unknown) => void } | undefined>;
	state: ConnectionState | "failed";
	ready: boolean;
	holder: BrowserTab["holder"];
	epoch: number;
	viewportWidth: number;
	viewportHeight: number;
	viewportScale: number;
}) {
	const { t } = useMessages(messages);
	const pixelWidth = viewportWidth * viewportScale;
	const pixelHeight = viewportHeight * viewportScale;
	const keyboard = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	const surfaceOf = useEffectEvent(() => canvas.current);
	const transmit = useEffectEvent((event: unknown) =>
		connection.current?.send(event),
	);
	// The first gesture while Hooty is driving only takes over. Never replay it against a page that may have moved.
	useEffect(() => {
		const surface = surfaceOf();
		if (!surface || state !== "connected" || !ready) return;
		const send = (event: unknown) => {
			if (surface.width !== pixelWidth || surface.height !== pixelHeight)
				return;
			transmit({
				type: "input",
				epoch,
				event,
				width: viewportWidth,
				height: viewportHeight,
			});
		};
		const point = (e: MouseEvent) => {
			const box = surface.getBoundingClientRect();
			return {
				x: Math.round(((e.clientX - box.left) * viewportWidth) / box.width),
				y: Math.round(((e.clientY - box.top) * viewportHeight) / box.height),
			};
		};
		const wheel = (e: WheelEvent) => {
			e.preventDefault();
			if (holder !== "user") return transmit({ type: "takeover" });
			const scale =
				e.deltaMode === 1
					? 16
					: e.deltaMode === 2
						? viewportHeight
						: viewportHeight / surface.getBoundingClientRect().height;
			send({
				kind: "wheel",
				...point(e),
				deltaX: Math.round(e.deltaX * scale),
				deltaY: Math.round(e.deltaY * scale),
			});
		};
		let pressed: number | undefined;
		const pointer = (e: PointerEvent) => {
			if (!e.isPrimary) return;
			const type =
				e.type === "pointerdown"
					? "down"
					: e.type === "pointermove"
						? "move"
						: "up";
			if (type === "down") {
				e.preventDefault();
				if (holder !== "user") return transmit({ type: "takeover" });
				pressed = e.pointerId;
				surface.setPointerCapture(e.pointerId);
				keyboard.current?.focus({ preventScroll: true });
			}
			if (
				holder !== "user" ||
				(type === "up" && pressed !== e.pointerId) ||
				(type === "move" && e.buttons && pressed !== e.pointerId)
			)
				return;
			if (type === "up") pressed = undefined;
			send({
				kind: "mouse",
				type,
				...point(e),
				button: e.button === 1 ? "middle" : e.button === 2 ? "right" : "left",
				buttons: e.buttons,
				modifiers: modifiersOf(e),
			});
		};
		const listeners = new AbortController();
		const { signal } = listeners;
		surface.addEventListener("wheel", wheel, { passive: false, signal });
		for (const name of [
			"pointerdown",
			"pointermove",
			"pointerup",
			"pointercancel",
		] as const)
			surface.addEventListener(name, pointer, { signal });
		return () => listeners.abort();
	}, [
		state,
		ready,
		holder,
		epoch,
		viewportWidth,
		viewportHeight,
		pixelWidth,
		pixelHeight,
	]);

	const active = state === "connected" && ready && holder === "user";
	const textInput = (input: HTMLTextAreaElement) => {
		const text = input.value;
		input.value = "";
		if (active && text)
			connection.current?.send({
				type: "input",
				epoch,
				width: viewportWidth,
				height: viewportHeight,
				event: { kind: "text", text: text.slice(0, 65536) },
			});
	};
	return (
		<>
			<canvas
				aria-label={title || t("title")}
				data-page-size={`${pixelWidth}x${pixelHeight}`}
				ref={canvas}
				onContextMenu={(e) => {
					e.preventDefault();
					const surface = e.currentTarget;
					if (
						!active ||
						!local ||
						surface.width !== pixelWidth ||
						surface.height !== pixelHeight
					)
						return;
					const box = surface.getBoundingClientRect(),
						parent = surface.parentElement?.getBoundingClientRect();
					if (!parent) return;
					tools?.current?.menu(
						Math.floor(((e.clientX - box.left) * viewportWidth) / box.width),
						Math.floor(((e.clientY - box.top) * viewportHeight) / box.height),
						e.clientX - parent.left,
						e.clientY - parent.top,
					);
				}}
			/>
			<textarea
				aria-label={t("title")}
				disabled={!active}
				className={styles.keyboard}
				ref={keyboard}
				autoComplete="off"
				autoCapitalize="off"
				spellCheck={false}
				onCompositionStart={() => {
					composing.current = true;
				}}
				onCompositionEnd={(e) => {
					composing.current = false;
					textInput(e.currentTarget);
				}}
				onInput={(e) => {
					if (!composing.current) textInput(e.currentTarget);
				}}
				onKeyDown={(e) => {
					if (
						!active ||
						composing.current ||
						e.nativeEvent.isComposing ||
						e.keyCode === 229
					)
						return;
					if (
						["Control", "Shift", "Alt", "Meta", "Dead", "Process"].includes(
							e.key,
						)
					)
						return;
					if (
						tools &&
						(e.metaKey || e.ctrlKey) &&
						!e.shiftKey &&
						!e.altKey &&
						e.key.toLowerCase() === "p"
					) {
						e.preventDefault();
						e.stopPropagation();
						tools.current?.print();
						return;
					}
					if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
						e.stopPropagation();
						return;
					}
					if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
						e.stopPropagation();
						return;
					}
					if (
						!/^(Enter|Tab|Escape|Backspace|Delete|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|a)$/i.test(
							e.key,
						)
					)
						return;
					e.preventDefault();
					e.stopPropagation();
					const modifiers = modifiersOf(e);
					connection.current?.send({
						type: "input",
						epoch,
						width: viewportWidth,
						height: viewportHeight,
						event: { kind: "key", key: e.key, code: e.code, modifiers },
					});
				}}
			/>
			{active && local && tools && (
				<PageMenu
					key={`${local.rev}:${epoch}:${viewportWidth}:${viewportHeight}`}
					tools={tools}
					stamp={{
						epoch,
						documentRev: local.rev,
						width: viewportWidth,
						height: viewportHeight,
					}}
					open={local.open}
					origin={local.origin}
					focus={() => keyboard.current?.focus({ preventScroll: true })}
					send={(message) => connection.current?.send(message)}
				/>
			)}
		</>
	);
}
