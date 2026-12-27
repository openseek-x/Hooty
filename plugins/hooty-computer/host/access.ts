import { randomUUID } from "node:crypto";
import type { Answer } from "../contract.ts";
import type { BeforeInspection } from "./interrupt.ts";
import type { SurfacePort } from "./surface.ts";

// Trusted local binding only. Neither the worker nor any client can supply a
// response or access the channel, including when the request is cancelled.
export type Permission =
	| { status: "granted"; port?: SurfacePort }
	| {
			status:
				| BeforeInspection
				| "declined"
				| "missing_system_permission"
				| "permission_unavailable"
				| "panel_not_visible"
				| "catalog_changed"
				| "permissionRevoked"
				| "expired"
				| "outOfScope"
				| "locked";
	  };
export type Authorize = (
	name: string,
	reason: string,
	signal: AbortSignal,
) => Promise<Permission>;

type Entry = { name: string; app: string; granted: boolean };
type Offer = { run: string; until: number; choices: Map<string, Entry> };
type Pending = {
	scope: string;
	run: string;
	target: Entry;
	cancel: () => void;
};

export class AccessRequests {
	private offers = new Map<string, Offer>();
	private request?: Pending;
	private duration: number;
	private readonly refused: (
		scope: string,
		run: string,
		status: string,
		app: string,
	) => void;
	constructor(
		duration: number,
		refused: (scope: string, run: string, status: string, app: string) => void,
	) {
		this.refused = refused;
		this.duration = duration;
	}
	get scope() {
		return this.request?.scope;
	}
	candidates(
		scope: string,
		run: string,
		entries: Entry[],
		query?: string,
	): Answer {
		this.offers.delete(scope);
		if (query !== undefined && (!plain(query, 80) || /[/\\:]/u.test(query)))
			return { status: "invalid_text" };
		const key = query?.normalize("NFC").toLowerCase();
		const choices = new Map<string, Entry>();
		const candidates: NonNullable<Answer["candidates"]> = [];
		for (const entry of entries) {
			if (key && !entry.name.normalize("NFC").toLowerCase().includes(key))
				continue;
			if (entry.granted) {
				candidates.push({ name: entry.name, app: entry.app });
				continue;
			}
			const candidate = randomUUID();
			choices.set(candidate, entry);
			candidates.push({ name: entry.name, candidate });
		}
		if (choices.size)
			this.offers.set(scope, {
				run,
				choices,
				until: performance.now() + 60000,
			});
		return candidates.length
			? { status: "listed", candidates }
			: { status: "not_found" };
	}
	ask(
		scope: string,
		run: string,
		candidate: string,
		reason: string,
		validate: (entry: Entry) => boolean,
		prompt: (
			entry: Entry,
			reason: string,
			signal: AbortSignal,
		) => Promise<Permission>,
		allow: (entry: Entry, port?: SurfacePort) => void,
	): Answer | Promise<Answer> {
		if (this.request) return { status: "busy" };
		const offer = this.offers.get(scope);
		if (!offer || offer.run !== run || offer.until <= performance.now())
			return { status: "stale" };
		const target = offer.choices.get(candidate);
		if (!target) return { status: "stale" };
		this.offers.delete(scope);
		if (!plain(reason, 160)) return { status: "invalid_text" };
		if (!validate(target)) {
			this.refused(scope, run, "outOfScope", target.app);
			return { status: "outOfScope" };
		}
		const controller = new AbortController();
		const until = performance.now() + this.duration,
			deadline = Date.now() + this.duration;
		const fresh = () => performance.now() < until && Date.now() < deadline;
		const { promise, resolve } = Promise.withResolvers<Answer>();
		const finish = (result: Answer) => {
			if (this.request !== pending) return;
			this.request = undefined;
			clearTimeout(timer);
			if (result.status !== "granted") {
				controller.abort();
				if (result.status !== "stopped")
					this.refused(scope, run, result.status, target.app);
			}
			resolve(result);
		};
		const pending: Pending = {
			scope,
			run,
			target,
			cancel: () => finish({ status: "stopped" }),
		};
		this.request = pending;
		const timer = setTimeout(
			() => finish({ status: "expired" }),
			this.duration,
		);
		void (async () => {
			const response = await prompt(target, reason, controller.signal);
			if (response.status !== "granted")
				return finish({ status: fresh() ? response.status : "expired" });
			// A completion after stop/expiry cannot authorize another run or
			// leak a reserved native connection. Verify after the human wait.
			if (
				this.request !== pending ||
				!fresh() ||
				!validate(target) ||
				!fresh() ||
				controller.signal.aborted
			) {
				response.port?.close();
				return finish({ status: fresh() ? "outOfScope" : "expired" });
			}
			allow(target, response.port);
			this.invalidate(target.app);
			finish({
				status: "granted",
				targets: [{ app: target.app, name: target.name }],
			});
		})().catch(() => finish({ status: "permission_unavailable" }));
		return promise;
	}
	private invalidate(app: string) {
		for (const offer of this.offers.values()) {
			for (const [key, entry] of offer.choices)
				if (entry.app === app) offer.choices.delete(key);
		}
	}
	end(scope: string, run?: string) {
		if (!run || this.offers.get(scope)?.run === run) this.offers.delete(scope);
		if (this.request?.scope === scope && (!run || this.request.run === run))
			this.request.cancel();
	}
	revoke(app?: string) {
		if (app) this.invalidate(app);
		else this.offers.clear();
		if (this.request && (!app || this.request.target.app === app))
			this.request.cancel();
	}
}
function plain(text: string, max: number) {
	return (
		typeof text === "string" &&
		text.trim().length > 0 &&
		text === text.trim() &&
		text.length <= max &&
		text.isWellFormed() &&
		!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
	);
}
