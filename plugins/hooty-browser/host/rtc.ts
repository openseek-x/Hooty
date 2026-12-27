import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { SenderOp } from "./rtc-script.ts";

// Chromium's mDNS names are not always resolvable between separate local profiles. Only the signed loopback
// viewer receives a host offer. Use the machine's own addresses, never a viewer-supplied ICE destination.
export function hostOffer(sdp: string) {
	const ips = Array.from(
		new Set(
			Object.values(networkInterfaces()).flatMap(
				(rows) =>
					rows
						?.filter((x) => x.family === "IPv4" && !x.internal)
						.map((x) => x.address) ?? [],
			),
		),
	).slice(0, 8);
	let count = 0;
	const output = sdp.split("\r\n").flatMap((line) => {
		if (!line.startsWith("a=candidate:")) return [line];
		const fields = line.split(" ");
		if (
			fields[2]?.toLowerCase() !== "udp" ||
			fields[7] !== "host" ||
			!/^\d+$/.test(fields[5]) ||
			count >= 24
		)
			return [];
		const addrs = fields[4].endsWith(".local")
			? ips
			: ips.filter((ip) => ip === fields[4]);
		count += addrs.length;
		return addrs.map((ip) => {
			const result = [...fields];
			result[4] = ip;
			return result.join(" ");
		});
	});
	return count ? output.join("\r\n") : undefined;
}

// Only a passive answer to our offer. The viewer initiates ICE checks. Disallow candidates, legacy connection
// addresses, application data, or extra sending media. Never pass an untrusted trickle endpoint to Chromium.
export function receiverAnswer(sdp: string, audio: boolean) {
	if (sdp.length > 32768 || /[^\x20-\x7e\r\n]/.test(sdp)) return;
	const lines = sdp.split("\r\n");
	let video = 0,
		sound = 0,
		directions = 0;
	for (const line of lines) {
		if (!/^[ -~]*$/.test(line)) return;
		if (line.startsWith("m=")) {
			if (/^m=video 9 UDP\/TLS\/RTP\/SAVPF [0-9 ]+$/.test(line)) video++;
			else if (/^m=audio 9 UDP\/TLS\/RTP\/SAVPF [0-9 ]+$/.test(line)) sound++;
			else return;
		} else if (line === "a=recvonly") directions++;
		else if (line.startsWith("a=")) {
			if (
				!/^a=(?:group|msid-semantic|ice-ufrag|ice-pwd|ice-options|fingerprint|setup|mid|rtcp-fb|rtcp-xr|extmap|rtpmap|fmtp|rid|simulcast):/.test(
					line,
				) &&
				![
					"a=rtcp:9 IN IP4 0.0.0.0",
					"a=rtcp-mux",
					"a=rtcp-rsize",
					"a=extmap-allow-mixed",
					"a=rtcp-mux-only",
				].includes(line)
			)
				return;
		} else if (
			line &&
			!["v=0", "s=-", "t=0 0", "c=IN IP4 0.0.0.0"].includes(line) &&
			!/^o=- \d+ \d+ IN IP4 127\.0\.0\.1$/.test(line)
		)
			return;
	}
	if (video === 1 && sound === Number(audio) && directions === video + sound)
		return sdp;
}

type Attempt = {
	key: string;
	audio: boolean;
	answered: boolean;
	live: boolean;
	latest?: Buffer;
	detail?: Buffer;
	refined?: number;
	busy: boolean;
	timer?: ReturnType<typeof setTimeout>;
	health?: ReturnType<typeof setInterval>;
	sent: number;
};
export class VideoSender {
	readonly #run: (op: SenderOp) => Promise<unknown>;
	readonly #notify: (message: unknown) => void;
	readonly #resume: () => void;
	#peer?: Attempt;
	#closed = false;
	constructor(
		run: (op: SenderOp) => Promise<unknown>,
		notify: (message: unknown) => void,
		resume: () => void,
	) {
		this.#run = run;
		this.#notify = notify;
		this.#resume = resume;
	}
	async start(width: number, height: number, audio: boolean) {
		if (this.#closed || this.#peer) return;
		const key = randomUUID();
		const attempt: Attempt = {
			key,
			audio: false,
			live: false,
			answered: false,
			busy: false,
			sent: 0,
		};
		this.#peer = attempt;
		attempt.timer = setTimeout(() => this.stop(), 6500);
		attempt.timer.unref();
		try {
			const offer = (await this.#run({
				kind: "offer",
				key,
				width,
				height,
				audio,
			})) as { sdp: string; audio: boolean } | undefined;
			if (attempt !== this.#peer) return;
			const sdp = offer && hostOffer(offer.sdp);
			if (!offer || !sdp) return this.stop();
			attempt.audio = offer.audio;
			this.#notify({
				type: "offer",
				key,
				sdp,
				audio: offer.audio,
				width,
				height,
			});
		} catch {
			if (this.#peer === attempt) this.stop();
		}
	}
	async answer(key: string, sdp: string) {
		const a = this.#peer;
		if (!a || a.key !== key || a.answered) return;
		if (!receiverAnswer(sdp, a.audio)) return this.stop();
		a.answered = true;
		if (!(await this.#run({ kind: "answer", key, sdp }).catch(() => false)))
			return this.stop(key);
		if (this.#peer !== a) return;
		a.health = setInterval(() => {
			void this.#run({ kind: "keep", key })
				.catch(() => false)
				.then((ok) => {
					if (!ok) this.stop(key);
				});
		}, 2000);
		a.health.unref();
		this.#resume();
	}
	ready(key: string) {
		const a = this.#peer;
		if (!a || a.key !== key || !a.health || a.live) return;
		clearTimeout(a.timer);
		a.live = true;
	}
	// Forward at most one source JPEG per picture the viewer drew. The sender can repeat an unchanged frame: the
	// viewer draws it over the sharp still, so count its pictures, not our frames. Use the original, already
	// viewport-checked image, not a new screenshot that might itself trigger a repaint.
	refine(key: string, id: number) {
		const a = this.#peer;
		if (
			!a?.live ||
			a.key !== key ||
			a.busy ||
			!a.detail ||
			Date.now() - a.sent < 250 ||
			a.detail.length > 2 * 1024 * 1024
		)
			return;
		if (a.refined === id) return;
		a.refined = id;
		this.#notify({
			type: "detail",
			key,
			id,
			jpeg: a.detail.subarray(4).toString("base64"),
		});
	}
	frame(data: Buffer) {
		const a = this.#peer;
		if (!a?.health) return false;
		a.latest = data;
		if (!a.busy) void this.#draw(a);
		return a.live;
	}
	async #draw(a: Attempt) {
		a.busy = true;
		while (this.#peer === a && a.latest) {
			const delay = 42 - (Date.now() - a.sent);
			if (delay > 0) await new Promise((r) => setTimeout(r, delay));
			if (this.#peer !== a || !a.latest) return;
			a.detail = a.latest;
			const jpeg = a.latest.subarray(4).toString("base64");
			a.latest = undefined;
			a.sent = Date.now();
			const ok = await this.#run({ kind: "draw", key: a.key, jpeg }).catch(
				() => false,
			);
			if (!ok) return this.stop(a.key);
		}
		a.busy = false;
	}
	stop(key?: string) {
		const a = this.#peer;
		if (!a || (key && a.key !== key)) return;
		this.#peer = undefined;
		clearTimeout(a.timer);
		clearInterval(a.health);
		a.latest = undefined;
		void this.#run({ kind: "stop", key: a.key }).catch(() => {});
		if (!this.#closed) {
			this.#notify({ type: "fallback", key: a.key });
			this.#resume();
		}
	}
	close() {
		this.#closed = true;
		this.stop();
	}
}
