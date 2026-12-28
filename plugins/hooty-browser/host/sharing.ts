import { randomInt } from "node:crypto";
import { forbidden } from "@earendil-works/pi-roam/v1";
import type { BrowserTab, TabId } from "../contract.ts";
import { messages } from "../messages.ts";
import type { BrowserHost, InputEvent, Viewer } from "./browser-host.ts";

export type RemoteDevice = Viewer & { close: () => void };
type Pending = {
	session: string;
	owner: string;
	device: RemoteDevice;
	expires: number;
	timer: ReturnType<typeof setTimeout>;
};
type Share = {
	owner: string;
	mode: "view" | "control";
	until: number;
	device: RemoteDevice;
	session: string;
	tab: TabId;
	epoch: number;
	detach: () => void;
};

// Pairing authorizes one already authenticated, live connection, not an account or a reusable bearer URL.
// No list of tabs or pending devices can be queried by the remote device. Nothing survives disconnect.
export class Sharing {
	readonly #pending = new Map<string, Pending>();
	readonly #active = new Map<TabId, Share>();
	readonly #host: BrowserHost;
	constructor(host: BrowserHost) {
		this.#host = host;
	}
	wait(session: string, owner: string, device: RemoteDevice) {
		if (this.#pending.size >= 16)
			throw forbidden("browser: too many pairing requests");
		let code: string;
		do {
			code = String(randomInt(10000000, 100000000));
		} while (this.#pending.has(code));
		const expires = Date.now() + 120_000;
		const timer = setTimeout(() => {
			this.#pending.delete(code);
			device.close();
		}, 120_000);
		timer.unref();
		this.#pending.set(code, { session, owner, device, expires, timer });
		device.sendJson({ type: "pair", code, expires });
		return () => {
			clearTimeout(timer);
			if (this.#pending.get(code)?.device === device)
				this.#pending.delete(code);
			for (const share of this.#active.values())
				if (share.device === device)
					this.#host.takeControl(share.session, share.tab);
		};
	}
	status(tab: TabId): BrowserTab["remote"] {
		const grant = this.#active.get(tab);
		return grant
			? { mode: grant.mode, until: grant.until, connected: true }
			: undefined;
	}
	pair(
		session: string,
		owner: string,
		prepare: () => BrowserTab,
		code: string | undefined,
		mode: "view" | "control",
	) {
		const pending = code && this.#pending.get(code);
		if (
			!pending ||
			pending.session !== session ||
			pending.owner !== owner ||
			pending.expires <= Date.now()
		)
			throw forbidden("browser: unavailable device", {
				message: messages.message("pairExpired"),
			});
		const row = prepare();
		this.#pending.delete(code);
		clearTimeout(pending.timer);
		const { device } = pending;
		const grant: Share = {
			owner,
			session,
			tab: row.tab,
			epoch: row.epoch,
			device,
			mode,
			until: Date.now() + 600_000,
			detach: () => {},
		};
		this.#active.set(row.tab, grant);
		// Whitelist the display fields. Never forward the local tab row, downloads, dialogs, approval details or URL.
		try {
			grant.detach = this.#host.addViewer(session, row.tab, {
				visible: () => device.visible?.() !== false,
				sendFrame: (frame) => {
					if (this.#valid(grant)) device.sendFrame(frame);
				},
				sendJson: (value) => {
					const message = value as { type: string; tab?: BrowserTab };
					if (message.type === "closed") return this.stop(row.tab);
					if (message.type !== "state" || !message.tab || !this.#valid(grant))
						return;
					const {
						origin,
						viewportWidth,
						viewportHeight,
						viewportScale,
						epoch,
					} = message.tab;
					if (
						epoch !== grant.epoch ||
						message.tab.private ||
						origin !== row.origin
					)
						return this.stop(row.tab);
					device.sendJson({
						type: "screen",
						origin,
						mode,
						until: grant.until,
						width: viewportWidth,
						height: viewportHeight,
						scale: viewportScale,
						epoch,
					});
				},
			});
		} catch (error) {
			this.stop(row.tab);
			throw error;
		}
	}
	#valid(grant: Share) {
		return this.#active.get(grant.tab) === grant && grant.until > Date.now();
	}
	audience(device: RemoteDevice) {
		for (const grant of this.#active.values())
			if (grant.device === device)
				this.#host.audience(grant.session, grant.tab);
	}
	async input(
		device: RemoteDevice,
		epoch: number,
		event: InputEvent,
		width?: number,
		height?: number,
	) {
		for (const grant of this.#active.values())
			if (
				grant.device === device &&
				grant.mode === "control" &&
				grant.epoch === epoch &&
				this.#valid(grant)
			) {
				if (!width || !height) return;
				await this.#host.input(
					grant.session,
					grant.tab,
					epoch,
					event,
					width,
					height,
					device,
				);
				return;
			}
	}
	controls(tab: TabId, device: RemoteDevice) {
		const grant = this.#active.get(tab);
		return (
			!!grant &&
			this.#valid(grant) &&
			grant.mode === "control" &&
			grant.device === device
		);
	}
	stop(tab: TabId) {
		const grant = this.#active.get(tab);
		if (!grant) return;
		this.#active.delete(tab);
		grant.detach();
		grant.device.close();
	}
	expire(now: number) {
		for (const grant of this.#active.values())
			if (grant.until <= now) this.#host.takeControl(grant.session, grant.tab);
	}
	endSession(session: string) {
		this.#end((entry) => entry.session === session);
	}
	endOwner(owner: string) {
		this.#end((entry) => entry.owner === owner);
	}
	#end(matches: (entry: Pending | Share) => boolean) {
		for (const [code, pending] of this.#pending) {
			if (!matches(pending)) continue;
			this.#pending.delete(code);
			clearTimeout(pending.timer);
			pending.device.close();
		}
		for (const grant of this.#active.values())
			if (matches(grant)) this.stop(grant.tab);
	}
	dispose() {
		for (const tab of this.#active.keys()) this.stop(tab);
		for (const { timer, device } of this.#pending.values()) {
			clearTimeout(timer);
			device.close();
		}
		this.#pending.clear();
	}
}
