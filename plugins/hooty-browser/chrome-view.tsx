import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import type { BrowserAccess } from "./stream.ts";

// Public id pinned by the developer manifest. The extension is installed separately, never in a Hooty profile.
export const EXTENSION_ID = "fmihjcphjoghkbaclbamhbndojikgbco";
type Reply =
	| { type: "pair"; code: string }
	| { type: "paired" }
	| { type: "shared"; origin: string; control: boolean }
	| { type: "image"; seq: number; data: string };
type Port = {
	disconnect(): void;
	postMessage(m: unknown): void;
	onDisconnect: { addListener(fn: () => void): void };
	onMessage: { addListener(fn: (m: Reply) => void): void };
};
type Runtime = {
	connect: (id: string, opts: { name: string }) => Port;
	lastError?: unknown;
};
export function ChromeView({
	browser,
	close,
}: {
	browser: BrowserAccess;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(browser);
	const [stage, set] = useState<
		"connecting" | "pair" | "paired" | "shared" | "ended"
	>("connecting");
	const [code, pair] = useState("");
	const [origin, site] = useState("");
	const [control, grant] = useState(false);
	const canvas = useRef<HTMLCanvasElement>(null);
	const act =
		useRef<
			(kind: "click" | "scroll", x: number, y: number, delta: number) => void
		>(undefined);
	useEffect(() => {
		if (!canvas.current) return;
		const screen = canvas.current;
		const runtime = (window as Window & { chrome?: { runtime?: Runtime } })
			.chrome?.runtime;
		let socket: WebSocket | undefined,
			port: Port | undefined,
			ended = false,
			deadline: ReturnType<typeof setTimeout>,
			seq = 0,
			painting = false;
		const stop = () => {
			if (ended) return;
			ended = true;
			clearTimeout(deadline);
			act.current = undefined;
			screen.width = 0;
			port?.disconnect();
			socket?.close();
			site("");
			pair("");
			grant(false);
			set("ended");
		};
		const heartbeat = () => {
			clearTimeout(deadline);
			deadline = setTimeout(stop, 11000);
		};
		const send = (m: unknown) => {
			if (!ended)
				try {
					port?.postMessage(m);
				} catch {
					stop();
				}
		};
		// Do not drive background capture. At most one unacknowledged frame may arrive while hidden.
		let awaiting = false;
		const acknowledge = () => {
			if (!awaiting || document.hidden || ended) return;
			awaiting = false;
			send({ type: "painted", seq });
		};
		async function message(m: Reply) {
			if (ended) return;
			if (m.type === "pair") {
				pair(m.code);
				set("pair");
			}
			if (m.type === "paired") {
				pair("");
				set("paired");
			}
			if (m.type === "shared") {
				site(m.origin);
				grant(m.control);
				set("shared");
				if (m.control)
					act.current = (type, px, py, delta) => {
						if (!seq || document.hidden || !screen.width || !screen.height)
							return;
						const r = screen.getBoundingClientRect();
						const scale = Math.min(
							r.width / screen.width,
							r.height / screen.height,
						);
						if (!scale) return;
						const w = scale * screen.width,
							h = scale * screen.height;
						send({
							type,
							seq,
							x: (px - r.left - (r.width - w) / 2) / w,
							y: (py - r.top - (r.height - h) / 2) / h,
							delta,
						});
					};
			}
			if (m.type !== "image") return;
			if (
				painting ||
				m.seq !== seq + 1 ||
				m.data.length > 4194304 ||
				!m.data.startsWith("/9j/")
			)
				return stop();
			painting = true;
			const image = new Image();
			image.src = `data:image/jpeg;base64,${m.data}`;
			await image.decode();
			if (ended) return;
			if (image.naturalWidth > 12288 || image.naturalHeight > 9216)
				return stop();
			screen.width = image.naturalWidth;
			screen.height = image.naturalHeight;
			screen.getContext("2d")?.drawImage(image, 0, 0);
			seq = m.seq;
			painting = false;
			awaiting = true;
			acknowledge();
		}
		heartbeat();
		void overlap((ctx) => browser.chromeLease({}, ctx))
			.then((result) => {
				if (ended) return;
				if (
					!runtime?.connect ||
					result.kind !== "done" ||
					location.protocol !== "http:" ||
					!["127.0.0.1", "localhost"].includes(location.hostname)
				)
					return stop();
				const url = new URL(result.value.url, location.href);
				if (url.origin !== location.origin) return stop();
				url.protocol = "ws:";
				const ws = new WebSocket(url);
				socket = ws;
				ws.onerror = ws.onclose = stop;
				ws.onmessage = (event) => {
					if (
						ended ||
						event.data !== "ping" ||
						ws.readyState !== WebSocket.OPEN
					)
						return stop();
					heartbeat();
					ws.send("pong");
					if (!port) {
						try {
							port = runtime.connect(EXTENSION_ID, {
								name: "hooty-browser-v1",
							});
							port.onDisconnect.addListener(() => {
								void runtime.lastError;
								stop();
							});
							port.onMessage.addListener((m) => {
								void message(m).catch(stop);
							});
						} catch {
							return stop();
						}
					}
					send({ type: "pulse" });
				};
			})
			.catch(stop);
		document.addEventListener("visibilitychange", acknowledge);
		window.addEventListener("pagehide", stop);
		return () => {
			document.removeEventListener("visibilitychange", acknowledge);
			window.removeEventListener("pagehide", stop);
			stop();
		};
	}, [browser, overlap]);
	return (
		<div className={styles.chromeView} data-chrome-stage={stage}>
			<div className={styles.bar}>
				<strong>Chrome</strong>
				<bdi>{origin}</bdi>
				<button
					type="button"
					data-drawer-close=""
					data-chrome-stop=""
					onClick={close}
				>
					{t(stage === "ended" ? "close" : "chromeStop")}
				</button>
			</div>
			{stage !== "shared" ? (
				<div className={styles.center}>
					{code && (
						<strong className={styles.pairCode} data-chrome-code="">
							{code}
						</strong>
					)}
					<p>
						{t(
							stage === "connecting"
								? "loading"
								: stage === "pair"
									? "chromePair"
									: stage === "paired"
										? "chromePaired"
										: "chromeEnded",
						)}
					</p>
				</div>
			) : (
				<p>{t(control ? "chromeControl" : "chromeReadOnly")}</p>
			)}
			<canvas
				ref={canvas}
				width={0}
				height={0}
				hidden={stage !== "shared"}
				data-chrome-frame=""
				onClick={(e) => {
					if (e.isTrusted) act.current?.("click", e.clientX, e.clientY, 0);
				}}
				onWheel={(e) => {
					if (e.isTrusted)
						act.current?.("scroll", e.clientX, e.clientY, e.deltaY);
				}}
			/>
		</div>
	);
}
