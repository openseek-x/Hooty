// The live view and input socket (`/x/hooty.browser/attach/<session>/<tab>`): one person's view of one tab.
// It carries JPEG frames from the host and mouse, wheel, keyboard and text input back, checked against the tab's epoch.

import {
	bool,
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	int,
	lit,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	abortWhenLost,
	Http,
	type HttpRequest,
	type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { MySignIns } from "@earendil-works/pi-roam/v1/sign-in";
import type { BrowserTab, TabId } from "./contract.ts";
import { BrowserDoor, TabId as TabIdSchema } from "./contract.ts";
import {
	liveHost,
	type RunningBrowsers,
	RunningBrowsersRegistry,
	type Viewer,
} from "./host/browser-host.ts";
import { GUID } from "./host/downloads.ts";
import { FrameWindow } from "./host/frame-window.ts";
import { VideoSender } from "./host/rtc.ts";
import { messages } from "./messages.ts";
import {
	ATTACH_PATH,
	CHROME_PATH,
	chromePreview,
	DOWNLOAD_PATH,
	VIEW_PATH,
} from "./own.ts";
import { browserPlugin } from "./plugin.ts";

/** A socket's frames may be this far behind before further frames are dropped (the next live frame catches up). */
const MAX_BACKLOG = 8 * 1024 * 1024;

/** The closes after which the page does not attach again. */
const CLOSE_GONE = 4404;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_RESTART = 1012;

/** A person's input event as the socket carries it. */
const MouseEvent = obj({
	kind: lit("mouse"),
	type: oneOf("move", "down", "up"),
	x: int(),
	y: int(),
	button: opt(oneOf("left", "right", "middle")),
	buttons: opt(int({ min: 0, max: 31 })),
	modifiers: opt(int({ min: 0, max: 15 })),
});
const WheelEvent = obj({
	kind: lit("wheel"),
	x: int(),
	y: int(),
	deltaX: int(),
	deltaY: int(),
});
const KeyEvent = obj({
	kind: lit("key"),
	key: str({ max: 64 }),
	code: str({ max: 64 }),
	modifiers: int({ min: 0, max: 15 }),
});
const TextEvent = obj({ kind: lit("text"), text: str({ max: 64 * 1024 }) });
const InputEventSchema = union([MouseEvent, WheelEvent, KeyEvent, TextEvent]);

const stamp = {
	id: int({ min: 1 }),
	epoch: int(),
	documentRev: int(),
	width: int(),
	height: int(),
};
/** Everything a live view may send. */
const ClientMessage = union([
	obj({ type: lit("menu"), ...stamp, x: int(), y: int() }),
	obj({ type: lit("pdf"), ...stamp }),
	obj({
		type: lit("input"),
		epoch: int(),
		event: InputEventSchema,
		width: opt(int()),
		height: opt(int()),
	}),
	obj({ type: lit("painted"), seq: int({ min: 0, max: 4294967295 }) }),
	obj({ type: lit("takeover") }),
	obj({ type: lit("video"), audio: bool() }),
	obj({ type: lit("answer"), key: str({ max: 40 }), sdp: str({ max: 32768 }) }),
	obj({ type: lit("playing"), key: str({ max: 40 }) }),
	obj({ type: lit("detail"), key: str({ max: 40 }), id: int({ min: 1 }) }),
	obj({ type: lit("jpeg") }),
	obj({ type: lit("visibility"), visible: bool() }),
	obj({
		type: lit("resize"),
		epoch: int(),
		width: int({ min: 160, max: 3840 }),
		height: int({ min: 120, max: 2400 }),
		scale: opt(int({ min: 1, max: 2 })),
	}),
]);

// A signed URL is checked only at the upgrade. The base's sign-in link table covers /chord, not an
// independent plugin socket. Follow the exact login as well as the role. A failed or truncated watch
// cannot prove a login is still active, so it is never enough to continue streaming.
async function followLogin(ctx: Ctx, lost: AbortController) {
	const principal = ctx.principal;
	if (
		principal?.kind !== "person" ||
		!principal.signIn ||
		lost.signal.aborted
	) {
		lost.abort();
		return;
	}
	const mine = await ctx.get(MySignIns, {}).catch(() => undefined);
	if (!mine) {
		lost.abort();
		return;
	}
	const watch = await mine.list.watch(ctx).catch(() => undefined);
	if (!watch) {
		mine.release();
		lost.abort();
		return;
	}
	const detach = () => {
		void watch.stop();
		mine.release();
	};
	if (lost.signal.aborted) {
		detach();
		return;
	}
	lost.signal.addEventListener("abort", detach, { once: true });
	if (!watch.value.rows.some((row) => row.signIn === principal.signIn)) {
		lost.abort();
		return;
	}
	watch.start(async (call) => {
		if (
			call.kind === "failed" ||
			!call.value.rows.some((row) => row.signIn === principal.signIn)
		)
			lost.abort();
	});
	void watch.closed.then(() => lost.abort());
}

/** Serves the attach socket on `host`. */
export function serveAttach(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, browserPlugin.id("attach"), (self) => {
		const running = self.registry(RunningBrowsersRegistry);
		self.contribute(Http, {
			routes: {
				[`GET ${DOWNLOAD_PATH}/:session/:tab/:id`]: {
					handler: async (request, ctx) => {
						const { session, tab, id } = request.params;
						if (
							!session ||
							!tab ||
							!id ||
							!GUID.test(id) ||
							checkValue(SessionId, session) !== undefined ||
							checkValue(TabIdSchema, tab) !== undefined
						)
							return { kind: "error", status: 400 };
						if (
							request.provenance.kind !== "local" ||
							ctx.principal?.kind !== "person" ||
							!ctx.principal.signIn ||
							running.value.kind !== "live"
						)
							return { kind: "error", status: 403 };
						const browser = running.value.host;
						const owner = String(ctx.principal.person);
						const allowed = () => browser.hasTab(session, tab as TabId, owner);
						if (!allowed()) return { kind: "error", status: 403 };
						const door = await ctx
							.get(BrowserDoor, { session: session as SessionId })
							.catch(() => undefined);
						if (!door) return { kind: "error", status: 403 };
						const lost = new AbortController();
						abortWhenLost(door, "enter", lost, ctx);
						await followLogin(ctx, lost);
						if (lost.signal.aborted) {
							door.release();
							return { kind: "error", status: 403 };
						}
						const reader = await browser
							.downloadReader(session, tab as TabId, id)
							.catch(() => undefined);
						const release = () => {
							lost.abort();
							door.release();
							void reader?.close().catch(() => {});
						};
						if (
							!reader ||
							!ctx.abortSignal ||
							ctx.abortSignal.aborted ||
							lost.signal.aborted ||
							!allowed()
						) {
							release();
							return { kind: "error", status: 404 };
						}
						ctx.abortSignal.addEventListener("abort", release, { once: true });
						return {
							kind: "bytes",
							mime: "application/octet-stream",
							download: reader.name,
							size: reader.size,
							ranges: false,
							headers: {
								"Cache-Control": "no-store",
								"X-Content-Type-Options": "nosniff",
							},
							read: async (offset, length) => {
								if (lost.signal.aborted || !allowed())
									throw new Error("browser: download permission lost");
								const chunk = await reader.read(offset, length);
								if (lost.signal.aborted || !allowed())
									throw new Error("browser: download permission lost");
								return chunk;
							},
						};
					},
				},
			},
			sockets: {
				[`${CHROME_PATH}/:session`]: chromeLease,
				[`${VIEW_PATH}/:session`]: (socket, request, ctx) =>
					remote(socket, request, running.value, ctx),
				[`${ATTACH_PATH}/:session/:tab`]: (socket, request, ctx) =>
					attach(socket, request, running.value, ctx),
			},
		});
	});
}

// Only a heartbeat. Chrome frames and gestures stay on the local extension Port, not in the server or worker.
async function chromeLease(
	socket: WebSocketHandle,
	request: HttpRequest,
	ctx: Ctx,
) {
	const session = request.params.session as SessionId;
	if (
		!chromePreview() ||
		!session ||
		checkValue(SessionId, session) !== undefined ||
		request.provenance.kind !== "local" ||
		request.headers.get("origin") !== request.origin ||
		ctx.principal?.kind !== "person" ||
		!ctx.principal.signIn
	)
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	const door = await ctx.get(BrowserDoor, { session }).catch(() => undefined);
	if (!door) return socket.close(CLOSE_FORBIDDEN, "forbidden");
	const lost = new AbortController();
	let timer: ReturnType<typeof setInterval> | undefined;
	lost.signal.addEventListener(
		"abort",
		() => {
			clearInterval(timer);
			door.release();
			socket.close(CLOSE_FORBIDDEN, "ended");
		},
		{ once: true },
	);
	socket.once("close", () => lost.abort());
	if (socket.readyState !== socket.OPEN) return lost.abort();
	abortWhenLost(door, "enter", lost, ctx);
	await followLogin(ctx, lost);
	if (lost.signal.aborted) return;
	const expires = Date.now() + 600000;
	let heard = Date.now();
	socket.on("message", (data, binary) => {
		if (binary || String(data) !== "pong") lost.abort();
		else heard = Date.now();
	});
	function pulse() {
		if (
			lost.signal.aborted ||
			socket.readyState !== socket.OPEN ||
			Date.now() >= expires ||
			Date.now() - heard > 12000
		)
			return lost.abort();
		socket.send("ping");
	}
	timer = setInterval(pulse, 3000);
	timer.unref();
	pulse();
}

/** One socket attached to one tab. */
async function attach(
	socket: WebSocketHandle,
	request: HttpRequest,
	running: RunningBrowsers,
	ctx: Ctx,
): Promise<void> {
	const { session: asked, tab: named } = request.params;
	if (
		asked === undefined ||
		named === undefined ||
		checkValue(SessionId, asked) !== undefined ||
		checkValue(TabIdSchema, named) !== undefined
	) {
		socket.close(CLOSE_GONE, "gone");
		return;
	}
	if (running.kind !== "live") {
		socket.close(CLOSE_RESTART, "restart");
		return;
	}
	if (
		request.provenance.kind !== "local" ||
		ctx.principal?.kind !== "person" ||
		!ctx.principal.signIn
	) {
		socket.close(CLOSE_FORBIDDEN, "forbidden");
		return;
	}
	const session = asked as SessionId;
	const tabId = named as TabId;
	const browser = liveHost(running);
	const door = await ctx.get(BrowserDoor, { session }).catch(() => undefined);
	if (!door) {
		socket.close(CLOSE_FORBIDDEN, "forbidden");
		return;
	}
	if (
		socket.readyState !== socket.OPEN ||
		!browser.hasTab(session, tabId, String(ctx.principal.person))
	) {
		door.release();
		socket.close(CLOSE_GONE, "gone");
		return;
	}
	const lost = new AbortController();
	abortWhenLost(door, "enter", lost, ctx);
	await followLogin(ctx, lost);
	if (lost.signal.aborted || socket.readyState !== socket.OPEN) {
		lost.abort();
		door.release();
		socket.close(CLOSE_FORBIDDEN, "forbidden");
		return;
	}
	lost.signal.addEventListener(
		"abort",
		() => socket.close(CLOSE_FORBIDDEN, "forbidden"),
		{ once: true },
	);
	let visible = true;
	const frames = new FrameWindow((frame) => {
		if (!visible || lost.signal.aborted || socket.readyState !== socket.OPEN)
			return true;
		if (socket.bufferedAmount > MAX_BACKLOG) return false;
		socket.send(frame, { binary: true });
		return true;
	});
	lost.signal.addEventListener("abort", () => frames.close(), { once: true });
	let row: BrowserTab | undefined;
	let lastStart = 0;
	let pageRequest = 0;
	const video = new VideoSender(
		(op) => browser.videoOperation(session, tabId, op),
		(message) => {
			if (socket.readyState === socket.OPEN)
				socket.send(JSON.stringify(message));
		},
		() => {
			frames.reset();
			if (visible && !lost.signal.aborted) browser.audience(session, tabId);
		},
	);
	const eligible = () =>
		visible &&
		(row?.profile === "personal" || row?.profile === "named") &&
		!row.private &&
		!row.remote &&
		row.holder === "user" &&
		!row.dialog &&
		!row.fileChooser &&
		!row.review &&
		!row.loading &&
		/^https?:/.test(row.url);
	lost.signal.addEventListener("abort", () => video.close(), { once: true });
	const viewer: Viewer = {
		visible: () => visible,
		sendJson: (message) => {
			const event = message as { type: string; tab?: BrowserTab };
			if (event.type === "state" && event.tab) {
				const prev = row;
				row = event.tab;
				const resized =
					prev?.documentRev !== row.documentRev ||
					prev?.viewportWidth !== row.viewportWidth ||
					prev?.viewportHeight !== row.viewportHeight ||
					prev?.viewportScale !== row.viewportScale;
				if (resized) frames.reset();
				if (!eligible() || prev?.epoch !== row.epoch || resized) video.stop();
			}
			if (event.type === "closed") {
				video.close();
				frames.close();
			}
			if (
				socket.readyState !== socket.OPEN ||
				socket.bufferedAmount > MAX_BACKLOG
			)
				return;
			socket.send(JSON.stringify(message));
		},
		sendFrame: (frame) => {
			if (!video.frame(frame)) frames.push(frame);
		},
	};
	const unsubscribe = browser.addViewer(session, tabId, viewer);
	socket.on(
		"message",
		(data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
			if (binary || lost.signal.aborted || socket.readyState !== socket.OPEN)
				return;
			const bytes = Array.isArray(data)
				? data.reduce((sum, entry) => sum + entry.length, 0)
				: data.byteLength;
			if (bytes > 512 * 1024) return;
			const text = Array.isArray(data)
				? Buffer.concat(data).toString("utf8")
				: data instanceof ArrayBuffer
					? Buffer.from(data).toString("utf8")
					: data.toString("utf8");
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				return;
			}
			if (checkValue(ClientMessage, parsed) !== undefined) return;
			const message = parsed as Static<typeof ClientMessage>;
			void handle(message).catch((error: unknown) => {
				viewer.sendJson({
					type: "error",
					message: error instanceof Error ? error.message : String(error),
				});
			});
		},
	);
	const heartbeat = setInterval(() => viewer.sendJson({ type: "ping" }), 15000);
	socket.once("close", () => {
		clearInterval(heartbeat);
		unsubscribe();
		lost.abort();
		door.release();
	});
	async function handle(message: Static<typeof ClientMessage>): Promise<void> {
		switch (message.type) {
			case "menu":
			case "pdf": {
				const { id, type } = message;
				const token = ++pageRequest;
				const valid = () =>
					visible &&
					!lost.signal.aborted &&
					token === pageRequest &&
					socket.readyState === socket.OPEN &&
					row?.epoch === message.epoch &&
					row.documentRev === message.documentRev &&
					row.holder === "user" &&
					!row.remote;
				if (!valid()) return;
				try {
					const data =
						message.type === "menu"
							? await browser.pageMenu(
									session,
									tabId,
									message,
									message.x,
									message.y,
									valid,
								)
							: { pdf: await browser.pagePdf(session, tabId, message, valid) };
					// Reply to this socket only, never through the tab's viewer broadcast.
					if (valid()) viewer.sendJson({ id, type, ...data });
				} catch {
					if (valid()) viewer.sendJson({ id, type, failed: true });
				}
				return;
			}
			case "video":
				if (!eligible() || !row || Date.now() - lastStart < 450) {
					viewer.sendJson({ type: "fallback" });
					return;
				}
				lastStart = Date.now();
				return video.start(
					row.viewportWidth * row.viewportScale,
					row.viewportHeight * row.viewportScale,
					message.audio,
				);
			case "answer":
				if (eligible()) return video.answer(message.key, message.sdp);
				return;
			case "detail":
				if (
					eligible() &&
					!lost.signal.aborted &&
					socket.bufferedAmount < 262144
				)
					video.refine(message.key, message.id);
				return;
			case "playing":
				if (eligible()) video.ready(message.key);
				return;
			case "jpeg":
				video.stop();
				return;
			case "painted":
				frames.acknowledge(message.seq);
				return;
			case "visibility":
				if (visible !== message.visible) {
					frames.reset();
					visible = message.visible;
					if (!visible) {
						pageRequest++;
						video.stop();
					}
					browser.audience(session, tabId);
				}
				return;
			case "input":
				if (!visible) return;
				if (
					(message.event.kind === "mouse" || message.event.kind === "wheel") &&
					(!message.width || !message.height)
				)
					return;
				return browser.input(
					session,
					tabId,
					message.epoch,
					message.event,
					message.width,
					message.height,
				);
			case "takeover":
				browser.takeControl(session, tabId);
				return;
			case "resize":
				return browser.setViewport(
					session,
					tabId,
					message.width,
					message.height,
					message.epoch,
					message.scale ?? 1,
				);
		}
	}
}

/** The server's refusal words for a socket that closes before the page attaches again. */
export const ATTACH_CLOSE_MESSAGES = {
	gone: messages.message("noTab"),
	forbidden: messages.message("notPresent"),
	restart: messages.message("restarting"),
} as const;

// Only a direct allowed HTTPS origin. Relays need separate bandwidth/logging guarantees, so fail closed there.
export function remoteOrigin({
	provenance,
	origin,
}: Pick<HttpRequest, "provenance" | "origin">) {
	return (
		provenance.kind === "remote" && origin === `https://${provenance.host}`
	);
}
async function remote(
	socket: WebSocketHandle,
	request: HttpRequest,
	running: RunningBrowsers,
	ctx: Ctx,
) {
	const session = request.params.session as SessionId;
	if (
		!session ||
		checkValue(SessionId, session) !== undefined ||
		!remoteOrigin(request) ||
		running.kind !== "live" ||
		ctx.principal?.kind !== "person" ||
		!ctx.principal.signIn
	)
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	const door = await ctx.get(BrowserDoor, { session }).catch(() => undefined);
	if (!door) return socket.close(CLOSE_FORBIDDEN, "forbidden");
	const lost = new AbortController();
	abortWhenLost(door, "view", lost, ctx);
	await followLogin(ctx, lost);
	const open = () => !lost.signal.aborted && socket.readyState === socket.OPEN;
	if (!open()) {
		lost.abort();
		door.release();
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	}
	let visible = true;
	const frames = new FrameWindow((frame) => {
		if (!visible || !open()) return true;
		if (socket.bufferedAmount > 2 * 1024 * 1024) return false;
		socket.send(frame, { binary: true });
		return true;
	});
	const device = {
		visible: () => visible,
		sendJson: (message: unknown) => {
			if (open()) socket.send(JSON.stringify(message));
		},
		sendFrame: (frame: Buffer) => frames.push(frame),
		close: () => {
			frames.close();
			socket.close(CLOSE_FORBIDDEN, "ended");
		},
	};
	const sharing = running.host.sharing;
	let detach = () => {};
	let lastReply = Date.now();
	const beat = setInterval(() => {
		if (Date.now() - lastReply > 40000) lost.abort();
		else device.sendJson({ type: "ping" });
	}, 15000);
	const end = () => {
		clearInterval(beat);
		detach();
		door.release();
		device.close();
	};
	lost.signal.addEventListener("abort", end, { once: true });
	socket.once("close", () => lost.abort());
	try {
		detach = sharing.wait(session, String(ctx.principal.person), device);
	} catch {
		lost.abort();
		return;
	}
	socket.on(
		"message",
		(data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
			if (!open() || binary) return;
			const body = Array.isArray(data)
				? Buffer.concat(data)
				: data instanceof ArrayBuffer
					? Buffer.from(data)
					: data;
			if (body.length > 128 * 1024) return lost.abort();
			if (body.length === 4 && body.toString() === "pong") {
				lastReply = Date.now();
				return;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(body.toString("utf8"));
			} catch {
				return;
			}
			if (checkValue(ClientMessage, parsed) !== undefined) return;
			const message = parsed as Static<typeof ClientMessage>;
			if (message.type === "painted") return frames.acknowledge(message.seq);
			if (message.type === "visibility" && visible !== message.visible) {
				frames.reset();
				visible = message.visible;
				sharing.audience(device);
			}
			if (message.type !== "input" || !visible) return;
			void sharing
				.input(
					device,
					message.epoch,
					message.event,
					message.width,
					message.height,
				)
				.catch(() => lost.abort());
		},
	);
}
