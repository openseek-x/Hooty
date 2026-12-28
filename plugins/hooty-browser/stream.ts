import {
	type ConnectionState,
	isChordError,
	keepConnected,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { Action, PlainAccess } from "@earendil-works/pi-roam/v1/web";
import type { Browsers, DownloadInfo, TabId } from "./contract.ts";
import { isTabId } from "./contract.ts";
import type { ActivityUpdate } from "./host/activity.ts";
import type { PageReply } from "./host/page-actions.ts";
import type { Signal } from "./video.ts";

export type BrowserAccess = PlainAccess<typeof Browsers>;

/** Each retry gets a new single-use address. No input is ever replayed on another connection. */
export function connect(
	browser: BrowserAccess,
	tab: TabId,
	overlap: Action["overlap"],
	view: {
		state: (state: ConnectionState | "failed") => void;
		frame: (data: ArrayBuffer) => void;
		activity: (activity: ActivityUpdate) => void;
		signal: (message: Signal) => void;
		page: (message: PageReply) => void;
		popup: (tab: TabId) => void;
		downloads: (items: DownloadInfo[]) => void;
		error: (text: string) => void;
	},
) {
	let current: WebSocket | undefined;
	let final = false;
	const loop = keepConnected({
		environment: {
			now: Date.now,
			online: () => navigator.onLine,
			after: (delay, fn) => {
				const id = setTimeout(fn, delay);
				return () => clearTimeout(id);
			},
			onWake: (listener) => {
				window.addEventListener("online", listener);
				window.addEventListener("pageshow", listener);
				document.addEventListener("visibilitychange", listener);
				return () => {
					window.removeEventListener("online", listener);
					window.removeEventListener("pageshow", listener);
					document.removeEventListener("visibilitychange", listener);
				};
			},
		},
		onState: (state) => view.state(final ? "failed" : state),
		canRetry: async () => !final,
		open: (events) => {
			const attempt = new AbortController();
			let socket: WebSocket | undefined;
			let silence: ReturnType<typeof setTimeout> | undefined;
			const end = () => {
				if (attempt.signal.aborted) return;
				clearTimeout(silence);
				if (socket === current) current = undefined;
				attempt.abort();
				socket?.close();
			};
			const heard = () => {
				events.received();
				clearTimeout(silence);
				silence = setTimeout(end, 45000);
			};
			void overlap(async (ctx) => {
				try {
					return await browser.attach(
						{ tab },
						withAbortSignal(attempt.signal, ctx),
					);
				} catch (error) {
					if (
						!attempt.signal.aborted &&
						isChordError(error) &&
						["forbidden", "gone", "invalid"].includes(error.code)
					)
						final = true;
					throw error;
				}
			})
				.then((result) => {
					if (attempt.signal.aborted) return;
					if (result.kind === "failed") return end();
					const url = new URL(result.value.url, location.href);
					url.protocol =
						url.protocol === "https:" || url.protocol === "wss:"
							? "wss:"
							: "ws:";
					const ws = new WebSocket(url);
					socket = ws;
					ws.binaryType = "arraybuffer";
					ws.onopen = () => {
						if (attempt.signal.aborted) return;
						current = ws;
						events.opened();
						heard();
					};
					ws.onmessage = (event) => {
						if (attempt.signal.aborted) return;
						heard();
						if (event.data instanceof ArrayBuffer)
							return view.frame(event.data);
						const message = JSON.parse(String(event.data));
						if (
							message.type === "offer" ||
							message.type === "fallback" ||
							message.type === "detail"
						)
							view.signal(message);
						if (message.type === "menu" || message.type === "pdf")
							view.page(message);
						if (
							message.type === "popup" &&
							typeof message.tab === "string" &&
							isTabId(message.tab)
						)
							view.popup(message.tab);
						if (message.type === "activity") view.activity(message);
						if (message.type === "downloads") view.downloads(message.downloads);
						if (message.type === "error") view.error(message.message);
						if (message.type === "closed") {
							final = true;
							end();
						}
					};
					ws.onclose = (event) => {
						if (attempt.signal.aborted) return;
						if (event.code === 4403 || event.code === 4404) final = true;
						end();
					};
				})
				.catch(end);
			return {
				close: end,
				onClose: (fn) =>
					attempt.signal.aborted
						? fn()
						: attempt.signal.addEventListener("abort", fn, { once: true }),
			};
		},
	});
	return {
		stop: () => loop.stop(),
		send(message: unknown) {
			if (current?.readyState === WebSocket.OPEN)
				current.send(JSON.stringify(message));
		},
	};
}

/** The newest pending frame wins while a JPEG decodes. No blob URL, CSP exception or React render per frame. */
export function painter(
	canvas: HTMLCanvasElement,
	first: () => void,
	painted: (seq: number) => void,
	canDraw: () => boolean = () => true,
) {
	let latest: ArrayBuffer | undefined;
	let painting = false;
	let stopped = false;
	let drawn = false;
	let generation = 0;
	async function draw() {
		painting = true;
		while (latest && !stopped) {
			const data = latest;
			const at = generation;
			latest = undefined;
			// Four bytes of frame sequence precede the JPEG. A reconnect may restart the sequence.
			const bitmap = await createImageBitmap(
				new Blob([new Uint8Array(data, 4)], { type: "image/jpeg" }),
			).catch(() => undefined);
			if (!bitmap) continue;
			if (!stopped && at === generation && canDraw()) {
				if (canvas.width !== bitmap.width || canvas.height !== bitmap.height)
					canvas.style.setProperty(
						"--frame-ratio",
						String(bitmap.width / bitmap.height),
					);
				if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
				if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
				canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
				painted(new DataView(data).getUint32(0));
				if (!drawn) {
					drawn = true;
					first();
				}
			}
			bitmap.close();
		}
		painting = false;
	}
	return {
		reset() {
			generation++;
			drawn = false;
			latest = undefined;
			canvas.width = 0;
		},
		push(data: ArrayBuffer) {
			if (stopped || data.byteLength < 6) return;
			latest = data;
			if (!painting) void draw();
		},
		stop() {
			stopped = true;
			latest = undefined;
		},
	};
}
