import {
	type PlainAccess,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { BrowserDoor } from "./contract.ts";
import { Surface } from "./live-view.tsx";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";
import { painter } from "./stream.ts";
import { usePictureVisibility } from "./visibility.ts";

type Screen = {
	type: "screen";
	origin: string;
	width: number;
	height: number;
	scale?: number;
	mode: "view" | "control";
	until: number;
	epoch: number;
};
// A disconnected device always needs a new code. No automatic reattach and no preview of the last image.
export function RemoteView({
	door,
}: {
	door: PlainAccess<typeof BrowserDoor>;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(door);
	const [attempt, start] = useState(0);
	const [code, show] = useState("");
	const [screen, set] = useState<Screen>();
	const connection = useRef<{ send: (event: unknown) => void }>(undefined);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [ready, painted] = useState(false);
	const active = useRef<WebSocket>(undefined);
	const visible = usePictureVisibility(canvas, !screen);
	const connected = !!screen;
	useEffect(() => {
		if (connected && active.current?.readyState === WebSocket.OPEN)
			active.current.send(JSON.stringify({ type: "visibility", visible }));
	}, [visible, connected]);
	useEffect(() => {
		const element = canvas.current;
		if (!attempt || !element) return;
		let socket: WebSocket | undefined;
		const paint = painter(
			element,
			() => painted(true),
			(seq) => {
				if (socket?.readyState === WebSocket.OPEN)
					socket.send(JSON.stringify({ type: "painted", seq }));
			},
		);
		let ended = false;
		let timer: ReturnType<typeof setTimeout>;
		const stop = () => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			active.current = undefined;
			socket?.close();
			paint.stop();
			element.width = 0;
			connection.current = undefined;
			set(undefined);
			show("");
			painted(false);
			start(0);
		};
		const heard = () => {
			clearTimeout(timer);
			timer = setTimeout(stop, 40000);
		};
		heard();
		void overlap((ctx) => door.view({}, ctx))
			.then((result) => {
				if (ended) return;
				if (result.kind !== "done") return stop();
				const url = new URL(result.value.url, location.href);
				if (url.protocol === "https:") url.protocol = "wss:";
				if (url.protocol !== "wss:" || url.host !== location.host)
					return stop();
				const ws = new WebSocket(url);
				active.current = ws;
				socket = ws;
				ws.binaryType = "arraybuffer";
				ws.onclose = stop;
				ws.onerror = stop;
				ws.onmessage = (event) => {
					if (ended) return;
					heard();
					if (event.data instanceof ArrayBuffer) return paint.push(event.data);
					const state = JSON.parse(event.data);
					if (state.type === "ping" && ws.readyState === ws.OPEN)
						ws.send("pong");
					if (state.type === "pair") show(state.code);
					if (state.type === "screen") {
						show("");
						set(state);
						connection.current =
							state.mode === "control"
								? {
										send: (event) => {
											if (!ended && ws.readyState === ws.OPEN)
												ws.send(JSON.stringify(event));
										},
									}
								: undefined;
					}
				};
			})
			.catch(stop);
		return stop;
	}, [attempt, overlap, door]);
	return (
		<section className={styles.pane} data-remote-browser="">
			{!screen && (
				<div className={styles.center}>
					<strong>{t("remoteTitle")}</strong>
					<p>{t("pairNote")}</p>
					{attempt ? (
						<>
							<strong className={styles.pairCode}>
								{code || t("connecting")}
							</strong>
							<button type="button" onClick={() => start(0)}>
								{t("dialogCancel")}
							</button>
						</>
					) : (
						<button
							type="button"
							className={styles.primary}
							onClick={() => start(1)}
						>
							{t("getCode")}
						</button>
					)}
				</div>
			)}
			{screen && (
				<div className={styles.bar}>
					<span>
						HTTPS ·{" "}
						{t(screen.mode === "control" ? "youControl" : "watchDevice")} ·{" "}
						{new Date(screen.until).toLocaleTimeString()}
						<br />
						<bdi>{screen.origin}</bdi>
					</span>
					<button type="button" onClick={() => start(0)}>
						{t("stopSharing")}
					</button>
				</div>
			)}
			<div
				className={styles.live}
				style={screen ? undefined : { display: "none" }}
				inert={screen?.mode !== "control"}
			>
				<Surface
					canvas={canvas}
					connection={connection}
					title={screen?.origin ?? ""}
					holder={screen?.mode === "control" ? "user" : "none"}
					epoch={screen?.epoch ?? 0}
					viewportWidth={screen?.width ?? 0}
					viewportHeight={screen?.height ?? 0}
					viewportScale={screen?.scale ?? 1}
					state="connected"
					ready={ready}
				/>
			</div>
		</section>
	);
}
