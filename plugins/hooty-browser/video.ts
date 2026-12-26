export type MediaMode = "auto" | "jpeg" | "audio";
export type MediaStatus =
	| "jpeg"
	| "connecting"
	| "video"
	| "silent"
	| "muted"
	| "playing"
	| "fallback";
export type Signal =
	| {
			type: "offer";
			sdp: string;
			key: string;
			audio: boolean;
			width: number;
			height: number;
	  }
	| { type: "detail"; key: string; id: number; jpeg: string }
	| { type: "fallback"; key?: string };

// Keep control and signaling on the signed socket. A track is not success: wait for a decoded frame of the
// right size. The JPEG decoder hands off the very same canvas, so focus and coordinate mapping don't change.
export class VideoReceiver {
	readonly #canvas: HTMLCanvasElement;
	readonly #send: (msg: unknown) => void;
	readonly #report: (status: MediaStatus) => void;
	#requested = false;
	#pc?: RTCPeerConnection;
	#element?: HTMLVideoElement;
	#timer?: ReturnType<typeof setTimeout>;
	#settle?: ReturnType<typeof setTimeout>;
	#picture = 0;
	#key?: string;
	#live = false;
	#audio = false;
	constructor(
		canvas: HTMLCanvasElement,
		send: (msg: unknown) => void,
		report: (status: MediaStatus) => void,
	) {
		this.#canvas = canvas;
		this.#send = send;
		this.#report = report;
	}
	get live() {
		return this.#live;
	}
	start(audio: boolean) {
		if (
			typeof RTCPeerConnection === "undefined" ||
			!HTMLVideoElement.prototype.requestVideoFrameCallback
		) {
			this.#report("fallback");
			return;
		}
		this.#audio = audio;
		this.#requested = true;
		this.#report("connecting");
		this.#timer = setTimeout(() => this.stop(true), 7000);
		this.#send({ type: "video", audio });
	}
	signal(message: Signal) {
		if (!this.#requested) return;
		if (message.type === "detail") {
			void this.#detail(message).catch(() => {});
			return;
		}
		if (message.type === "fallback") {
			if (!message.key || !this.#key || message.key === this.#key)
				this.stop(true);
			return;
		}
		if (this.#key) return;
		this.#key = message.key;
		void this.#offer(message).catch(() => {
			if (this.#key === message.key) this.stop(true);
		});
	}
	async #detail({ key, id, jpeg }: Extract<Signal, { type: "detail" }>) {
		const current = () =>
			this.#live && key === this.#key && id === this.#picture;
		if (!current() || jpeg.length > 3 * 1024 * 1024) return;
		const bitmap = await createImageBitmap(
			new Blob([Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0))], {
				type: "image/jpeg",
			}),
		);
		try {
			const canvas = this.#canvas;
			// A late still must never overwrite motion, a resized tab or a new grant.
			if (
				!current() ||
				bitmap.width !== canvas.width ||
				bitmap.height !== canvas.height
			)
				return;
			canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
			canvas.dataset.still = "true";
		} finally {
			bitmap.close();
		}
	}
	async #offer({
		sdp,
		key,
		width,
		height,
		audio,
	}: Extract<Signal, { type: "offer" }>) {
		const pc = new RTCPeerConnection({
			iceServers: [],
			bundlePolicy: "max-bundle",
		});
		this.#pc = pc;
		const element = document.createElement("video");
		this.#element = element;
		element.playsInline = true;
		element.muted = true;
		const media = new MediaStream();
		element.srcObject = media;
		const fail = () => {
			if (this.#pc === pc) this.stop(true);
		};
		pc.onconnectionstatechange = () => {
			if (["disconnected", "failed", "closed"].includes(pc.connectionState))
				fail();
		};
		pc.ontrack = ({ track }) => {
			if (this.#pc !== pc) return;
			track.onended = fail;
			media.addTrack(track);
			if (track.kind === "video") void element.play().catch(fail);
		};
		const draw = () => {
			if (this.#pc !== pc) return;
			const canvas = this.#canvas;
			if (
				element.videoWidth !== width ||
				element.videoHeight !== height ||
				canvas.width !== width ||
				canvas.height !== height
			)
				return fail();
			const context = canvas.getContext("2d");
			if (!context) return fail();
			context.drawImage(element, 0, 0);
			delete canvas.dataset.still;
			const id = ++this.#picture;
			clearTimeout(this.#settle);
			this.#settle = setTimeout(() => {
				if (this.#pc === pc && id === this.#picture)
					this.#send({ type: "detail", key, id });
			}, 500);
			if (!this.#live) {
				this.#live = true;
				clearTimeout(this.#timer);
				this.#send({ type: "playing", key });
				this.#report(audio ? "muted" : this.#audio ? "silent" : "video");
			}
			element.requestVideoFrameCallback(draw);
		};
		element.requestVideoFrameCallback(draw);
		await pc.setRemoteDescription({ type: "offer", sdp });
		const answer = await pc.createAnswer();
		await pc.setLocalDescription(answer);
		if (this.#pc !== pc || !answer.sdp) return;
		this.#send({ type: "answer", key, sdp: answer.sdp });
	}
	sound(on: boolean) {
		const element = this.#element;
		if (!element || !this.#live || !this.#audio) return;
		element.muted = !on;
		if (!on) {
			this.#report("muted");
			return;
		}
		void element
			.play()
			.then(() => {
				if (element === this.#element && !element.muted)
					this.#report("playing");
			})
			.catch(() => {
				if (element === this.#element) {
					element.muted = true;
					this.#report("muted");
				}
			});
	}
	stop(failed = false) {
		clearTimeout(this.#settle);
		this.#picture++;
		delete this.#canvas.dataset.still;
		const requested = this.#requested;
		this.#requested = false;
		this.#live = false;
		this.#key = undefined;
		clearTimeout(this.#timer);
		const pc = this.#pc;
		this.#pc = undefined;
		if (this.#element) {
			this.#element.muted = true;
			this.#element.pause();
			this.#element.srcObject = null;
			this.#element = undefined;
		}
		pc?.close();
		if (requested) this.#send({ type: "jpeg" });
		this.#report(failed ? "fallback" : "jpeg");
	}
}
