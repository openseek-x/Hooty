import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type {
	Answer,
	Call,
	MacAnswer,
	MacRequest,
	OwnerAction,
	PanelState,
} from "../contract.ts";
import type { Authorize } from "./access.ts";
import { Applications } from "./apps.ts";
import { Bridge, installed, type Mode, profile } from "./bridge.ts";
import type { Bookmark, Directory, Lookup } from "./catalog.ts";
import { cleanFrame } from "./frame.ts";
import { blocks, mayResume } from "./interrupt.ts";
import { controls, type Tree, type WindowInfo } from "./native.ts";
import { Live } from "./live.ts";
import { type SurfacePort, Surfaces } from "./surface.ts";

const snapshotMs = 30_000;
type Target = PanelState["target"];
type Review = NonNullable<PanelState["review"]>;
type Draft = { text: string; receipt: number };
type Book = {
	target: Target;
	revision: number;
	notice: string;
	drafts: Record<Target, Draft>;
	events: PanelState["events"];
};
type Writer = {
	scope: string;
	run: string;
	bridge: Bridge;
	pending: boolean;
	snapshot?: string;
	frameUntil?: number;
	window?: WindowInfo;
	tree?: Tree;
	interaction?: Answer["interaction"];
	timer?: NodeJS.Timeout;
	review?: Review;
	resolve?: (decision: string) => void;
};
const valid = (text: string) =>
	text.isWellFormed() &&
	!text.includes("\0") &&
	Buffer.byteLength(text) <= 16384;
const blank = (): Draft => ({ text: "", receipt: 0 });
export const scopeOf = (session: string, conversation: string) =>
	JSON.stringify([session, conversation]);

// One application grant per isolated server. Books contain synthetic data only, separated by conversation.
export class Desk {
	private dir: string;
	private apps: Applications;
	private surfaces: Surfaces;
	private directory?: Directory;
	// 通用界面操作。应用授权保留到 Hooty 退出、撤销或单主人身份变化。
	private live?: Live;
	// A desktop directory has at most one live run. Once the application has
	// created a document the rest of that run is confined to its new window.
	// Never reacquire a lookalike after a relist, pause or failed observation.
	private created?: { app: string; window: string; written: boolean };
	private lookup?: AbortController;
	private keys = new Map<string, Bookmark>();
	// The compiled desktop server provides one signed source. Never mix
	// dynamic membership with the legacy fixture or any injectable registry.
	bindDirectory(directory: Directory) {
		if (
			this.directory ||
			this.mode ||
			this.runs.size ||
			installed(this.dir) ||
			this.surfaces.active
		)
			throw Error("profile already bound");
		this.directory = directory;
		this.live = new Live(directory);
	}
	get hosted() {
		return this.directory !== undefined;
	}
	private async discover(
		scope: string,
		run: string,
		filter: Lookup,
		resume?: Bookmark,
	): Promise<Answer> {
		const source = this.directory;
		if (!source) return { status: "host_unavailable" };
		if (this.lookup || this.surfaces.pending) return { status: "busy" };
		this.surfaces.reset();
		this.keys.clear();
		this.lastTarget.delete(scope);
		const marker = new AbortController();
		this.lookup = marker;
		const current = () =>
			this.lookup === marker &&
			!marker.signal.aborted &&
			this.runs.get(scope) === run;
		try {
			const response = await source.lookup(filter, marker.signal);
			if (!current()) return { status: "stopped" };
			if (response.status !== "listed") return { status: response.status };
			const results = response.entries.filter(
				(row) => !resume || row.key.identity === resume.identity,
			);
			if (resume && results.length !== 1) return { status: "catalog_changed" };
			if (!results.length) return { status: "not_found" };
			for (const row of results) {
				const app = this.surfaces.register(
					row.name,
					() => {
						throw Error("a native connection is mandatory");
					},
					row.verify,
					async (...args) => {
						const choice = await row.authorize(...args);
						return choice.status === "granted" && !choice.port
							? { status: "permission_unavailable" }
							: choice;
					},
				);
				this.keys.set(app, row.key);
			}
			return this.surfaces.invoke(scope, run, { op: "candidates" }, () =>
				this.notify(),
			);
		} catch {
			if (!current()) return { status: "stopped" };
			this.surfaces.reset();
			this.keys.clear();
			return { status: "host_unavailable" };
		} finally {
			if (this.lookup === marker) this.lookup = undefined;
		}
	}
	private resetDirectory() {
		if (!this.directory) return;
		this.created = undefined;
		this.lookup?.abort();
		this.lookup = undefined;
		this.surfaces.reset();
		this.keys.clear();
	}
	// Server-owned provisioning only. Never allow callers to supply a factory
	// or to replace a running legacy profile with a different authority.
	registerNative(
		name: string,
		open: () => SurfacePort,
		verify?: () => void,
		authorize?: Authorize,
	) {
		if (
			this.directory ||
			this.mode ||
			installed(this.dir) ||
			(!this.surfaces.active && this.runs.size)
		)
			throw Error("profile already bound");
		const app = this.surfaces.register(name, open, verify, authorize);
		this.notify();
		return app;
	}
	private books = new Map<string, Book>();
	private listeners = new Set<() => void>();
	private allowed = false;
	private lastTarget = new Map<string, string>();
	private checkpoints = new Map<
		string,
		{ app: string; until: number; key?: Bookmark }
	>();
	private interrupt(scope: string, run: string, status: string, app?: string) {
		if (this.runs.get(scope) !== run) return;
		this.checkpoints.delete(scope);
		if (app && !this.created && mayResume(status))
			this.checkpoints.set(scope, {
				app,
				key: this.keys.get(app),
				until: performance.now() + 600_000,
			});
		this.end(scope, run);
	}
	private runs = new Map<string, string>();
	// Keep the boundary until this Desk has consumed the reply, not merely
	// until the transport resolves. A parallel request_user must not turn a
	// potentially dispatched action into a resumable read-only pause.
	private issuing = new Map<string, string>();
	private writer?: Writer;
	private mode?: Mode;
	private pilot?: Bridge;
	private pilotScope?: string;
	private initialAttach = false;
	private initialList = false;
	private dropPilot() {
		this.pilot?.close();
		this.pilot = undefined;
		this.pilotScope = undefined;
	}
	private get backend() {
		return this.mode ?? profile(this.dir);
	}
	private reviewMs: number;
	constructor(dir: string, reviewMs?: number) {
		this.dir = dir;
		this.apps = new Applications(dir);
		this.surfaces = new Surfaces(
			reviewMs ?? 130000,
			(scope, run, status, app) => this.interrupt(scope, run, status, app),
		);
		this.reviewMs = reviewMs ?? 60000;
	}
	watch(fn: () => void) {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}
	private notify() {
		for (const fn of this.listeners) fn();
	}
	private book(scope: string) {
		let book = this.books.get(scope);
		if (!book) {
			book = {
				target: "draft-a",
				drafts: { "draft-a": blank(), "draft-b": blank() },
				revision: 0,
				notice: "",
				events: [],
			};
			this.books.set(scope, book);
		}
		return book;
	}
	private record(scope: string, kind: string) {
		// An async reply can outlive session removal. Never recreate a deleted book.
		const book = this.books.get(scope);
		if (!book) return;
		book.events = [{ kind, at: Date.now() }, ...book.events.slice(0, 11)];
		this.notify();
	}
	view(scope: string): PanelState {
		const b = this.book(scope),
			w = this.writer,
			ours = w?.scope === scope;
		if (this.directory || this.surfaces.active) {
			const native = this.surfaces;
			return {
				available: true,
				mode: "native",
				nativeApps: native
					.rows()
					.filter((r) => r.granted)
					.map(({ app, name }) => ({ app, name })),
				running: this.runs.has(scope),
				allowed: native.allowed,
				target: b.target,
				...blank(),
				notice: b.notice,
				revision: b.revision,
				events: b.events,
				phase: native.pending
					? native.pending === scope
						? "working"
						: "busy"
					: native.allowed
						? "ready"
						: "idle",
			};
		}
		return {
			available: installed(this.dir, this.backend),
			mode: this.backend,
			running: this.runs.has(scope),
			allowed: this.backend === "apps" ? this.apps.allowed : this.allowed,
			...(this.backend === "apps" ? { applications: this.apps.rows() } : {}),
			target: b.target,
			...b.drafts[b.target],
			notice: b.notice,
			revision: b.revision,
			events: b.events,
			phase:
				this.backend === "apps"
					? this.apps.pending
						? this.apps.pending === scope
							? "working"
							: "busy"
						: this.apps.allowed
							? "ready"
							: "idle"
					: !this.allowed
						? "idle"
						: !w
							? "ready"
							: !ours
								? "busy"
								: w.review
									? "review"
									: w.pending
										? "working"
										: "ready",
			...(ours && w.review ? { review: w.review } : {}),
		};
	}
	private release(reason = "stopped") {
		const w = this.writer;
		if (!w) return;
		this.writer = undefined;
		clearTimeout(w.timer);
		w.resolve?.(reason);
		if (w.bridge !== this.pilot) w.bridge.close();
		else if (w.bridge.inFlight) {
			// A potentially dispatched call may not be resumed, including on another target.
			this.dropPilot();
			this.runs.delete(w.scope);
		}
	}
	// Only the worker's lifecycle creates run IDs. A tool cannot reopen a stopped request.
	begin(scope: string, run: string) {
		if (this.runs.has(scope) || (this.directory && this.runs.size > 0))
			return false;
		this.book(scope);
		this.runs.set(scope, run);
		this.notify();
		return true;
	}
	end(scope: string, run: string) {
		if (this.runs.get(scope) !== run) return;
		this.runs.delete(scope);
		this.issuing.delete(scope);
		this.lastTarget.delete(scope);
		this.apps.end(scope, run);
		this.surfaces.end(scope, run);
		this.live?.end(scopeOf(scope, run));
		this.resetDirectory();
		if (this.writer?.scope === scope) this.release();
		this.notify();
	}
	// A worker can be gone while a resumption bookmark survives. Include those
	// scopes too. Application-level grants belong to the owner, not a session.
	endSession(session: string, removed: boolean) {
		// begin() and owner() create a book before any scoped resources.
		const prefix = `[${JSON.stringify(session)},`;
		for (const scope of this.books.keys()) {
			if (!scope.startsWith(prefix)) continue;
			this.checkpoints.delete(scope);
			this.lastTarget.delete(scope);
			this.issuing.delete(scope);
			const run = this.runs.get(scope);
			if (run) this.end(scope, run);
			this.surfaces.end(scope);
			this.apps.end(scope);
			if (this.writer?.scope === scope) this.release();
			if (this.pilotScope === scope) this.dropPilot();
			if (removed) this.books.delete(scope);
		}
	}
	revoke() {
		this.allowed = false;
		this.apps.revoke();
		this.surfaces.revoke();
		this.live?.revoke();
		this.resetDirectory();
		this.dropPilot();
		if (this.mode && this.mode !== "sandbox") {
			for (const b of this.books.values()) {
				b.drafts = { "draft-a": blank(), "draft-b": blank() };
				b.notice = "";
				b.revision++;
			}
		}
		this.runs.clear();
		this.issuing.clear();
		this.lastTarget.clear();
		this.checkpoints.clear();
		this.release();
		this.notify();
	}
	dispose() {
		this.allowed = false;
		this.apps.revoke();
		this.surfaces.revoke();
		this.live?.revoke();
		this.resetDirectory();
		this.dropPilot();
		this.release();
		this.runs.clear();
		this.issuing.clear();
		this.lastTarget.clear();
		this.checkpoints.clear();
		this.directory?.dispose();
		this.books.clear();
		this.listeners.clear();
	}
	private revokeNative(app: string) {
		for (const [key, mark] of this.checkpoints)
			if (mark.app === app) this.checkpoints.delete(key);
		for (const [scope, run] of this.surfaces.revoke(app)) this.end(scope, run);
	}
	owner(scope: string, action: OwnerAction): string {
		const b = this.book(scope),
			w = this.writer;
		if (action.op === "revoke_native") {
			if (!this.surfaces.rows().some((t) => t.granted && t.app === action.app))
				return "unsupported";
			this.revokeNative(action.app);
			this.record(scope, action.op);
			return "ok";
		}
		if (
			(this.directory || this.surfaces.active) &&
			action.op !== "stop" &&
			action.op !== "revoke"
		)
			return "unsupported";
		if (action.op === "grant_app" || action.op === "revoke_app") {
			if (this.backend !== "apps") return "unsupported";
			this.mode = "apps";
			if (action.op === "grant_app") {
				const result = this.apps.grant(action.app);
				if (result !== "ok") return result;
			} else {
				this.apps.revoke(action.app);
				for (const [key, id] of this.runs) this.apps.end(key, id);
				this.runs.clear();
			}
			this.record(scope, action.op);
			return "ok";
		}
		if (
			this.backend === "apps" &&
			action.op !== "stop" &&
			action.op !== "revoke"
		)
			return "unsupported";
		switch (action.op) {
			case "enable":
				if (this.allowed || !installed(this.dir)) return "unavailable";
				this.mode = this.backend;
				this.allowed = true;
				break;
			case "revoke":
				this.revoke();
				break;
			case "stop":
				this.checkpoints.delete(scope);
				this.lastTarget.delete(scope);
				this.apps.end(scope);
				this.surfaces.end(scope);
				this.live?.end(scopeOf(scope, this.runs.get(scope) ?? ""));
				this.runs.delete(scope);
				if (w?.scope === scope) this.release();
				b.notice = "";
				break;
			case "select":
				if (w?.scope === scope) this.release("stale");
				b.target = action.target;
				b.revision++;
				break;
			case "edit":
				if (this.backend !== "sandbox") return "unsupported";
				// Owner edits need neither an application grant nor a separate "manual mode".
				if (b.revision !== action.revision || !valid(action.text))
					return "stale";
				if (w?.scope === scope) this.release("stale");
				b.drafts[b.target].text = action.text;
				b.revision++;
				break;
			case "decide": {
				if (!w || w.scope !== scope || w.review?.id !== action.id || !w.resolve)
					return "stale";
				const answer =
					Date.now() >= w.review.deadline
						? "expired"
						: action.approve
							? "approved"
							: "declined";
				this.resolve(w, answer);
				return answer;
			}
			default:
				return "unsupported";
		}
		this.record(scope, action.op);
		return "ok";
	}
	private resolve(w: Writer, result: string) {
		clearTimeout(w.timer);
		w.review = undefined;
		w.resolve?.(result);
		w.resolve = undefined;
		this.record(w.scope, result);
	}
	private confirm(w: Writer, review: Review) {
		w.review = review;
		return new Promise<string>((resolve) => {
			w.resolve = resolve;
			w.timer = setTimeout(() => this.resolve(w, "expired"), this.reviewMs);
			this.record(w.scope, "review");
		});
	}
	// Non-prompting and independent of any files left by legacy pilots. A
	// missing host is not an invitation to grant Accessibility to a shell.
	async nativeStatus(scope: string, run: string): Promise<Answer> {
		if (this.runs.get(scope) !== run) return { status: "stopped" };
		if (!this.directory && !this.surfaces.active)
			return { status: "host_unavailable" };
		if (this.directory?.online && !(await this.directory.online()))
			return { status: "host_unavailable" };
		if (this.runs.get(scope) !== run) return { status: "stopped" };
		return {
			status:
				this.surfaces.allowed || this.live?.allowed ? "ready" : "needs_grant",
		};
	}
	async mac(
		scope: string,
		run: string,
		request: MacRequest,
	): Promise<MacAnswer> {
		if (this.runs.get(scope) !== run) return { status: "stopped" };
		if (!this.live) return { status: "host_unavailable" };
		const answer = await this.live.request(scopeOf(scope, run), request);
		this.record(scope, answer.status);
		return answer;
	}
	// Service-side only, for binding the native authority to a live run.
	// No approval verb is exposed over the Worker or Web interfaces.
	async authorize(
		scope: string,
		run: string,
		candidate: string,
		reason: string,
	): Promise<Answer> {
		if (this.runs.get(scope) !== run) return { status: "stopped" };
		return this.surfaces.authorize(scope, run, candidate, reason);
	}
	async invoke(scope: string, run: string, call: Call): Promise<Answer> {
		if (call.op === "native" || this.directory || this.surfaces.active) {
			if (this.runs.get(scope) !== run) return { status: "stopped" };
			if (call.op === "request_user") {
				if (this.issuing.get(scope) === run) {
					this.interrupt(scope, run, "unknown");
					this.record(scope, "unknown");
					return { status: "unknown" };
				}
				this.interrupt(scope, run, "needs_user", this.lastTarget.get(scope));
				this.record(scope, "request_user");
				return { status: "needs_user" };
			}
			if (call.op === "status") return this.nativeStatus(scope, run);
			if (this.issuing.get(scope) === run) return { status: "busy" };
			if (call.op !== "native") return { status: "unsupported" };
			if (this.directory) {
				const q = call.request;
				if (this.lookup) return { status: "busy" };
				const target = this.created;
				if (target) {
					if (this.surfaces.pending) return { status: "busy" };
					const allowed =
						"app" in q &&
						q.app === target.app &&
						((q.op === "observe" && q.window === target.window) ||
							(!target.written &&
								(q.op === "fill" ||
									(q.op === "find" &&
										q.window === target.window &&
										q.operation === "fill" &&
										(!q.role || q.role === "textArea")))));
					if (!allowed) {
						this.interrupt(scope, run, "documentBound");
						this.record(scope, "documentBound");
						return { status: "documentBound" };
					}
				}
				if (q.op === "candidates" || q.op === "resume") {
					if (this.surfaces.pending) return { status: "busy" };
					const mark = this.checkpoints.get(scope);
					this.checkpoints.delete(scope);
					const key =
						q.op === "resume" && mark && performance.now() < mark.until
							? mark.key
							: undefined;
					const filter: Lookup | undefined =
						q.op === "candidates"
							? {
									intent: q.intent ?? (q.query ? "named" : "text"),
									query: q.query,
								}
							: key;
					if (!filter) return { status: "no_checkpoint" };
					const result = await this.discover(scope, run, filter, key);
					if (blocks(result.status) || result.status === "ambiguous")
						this.interrupt(scope, run, result.status);
					this.record(scope, result.status);
					return result;
				}
				if (!this.surfaces.active) return { status: "needs_grant" };
			}
			if (!this.surfaces.active) {
				this.interrupt(scope, run, "host_unavailable");
				return { status: "host_unavailable" };
			}
			let q = call.request;
			if (q.op === "resume") {
				const mark = this.checkpoints.get(scope);
				if (!mark || performance.now() >= mark.until) {
					this.checkpoints.delete(scope);
					return { status: "no_checkpoint" };
				}
				const next = this.surfaces.resume(scope, run, mark.app);
				if (next.status !== "busy") this.checkpoints.delete(scope);
				if (next.status === "outOfScope") {
					this.revokeNative(mark.app);
					this.end(scope, run);
				}
				return next;
			}
			if (q.op === "candidates" || q.op === "open")
				this.checkpoints.delete(scope);
			let granted: Answer["targets"];
			if ("candidate" in q) {
				if (q.op !== "open" || "app" in q) return { status: "unsupported" };
				const result = await this.authorize(scope, run, q.candidate, q.reason);
				this.record(scope, result.status);
				if (result.status !== "granted" || result.targets?.length !== 1)
					return result;
				if (this.runs.get(scope) !== run) return { status: "stopped" };
				granted = result.targets;
				q = { op: "open", app: granted[0].app };
			}
			const issuing = q.op === "open" || "snapshot" in q;
			if (issuing) {
				if (this.surfaces.pending || this.issuing.has(scope))
					return { status: "busy" };
				this.issuing.set(scope, run);
			}
			let result: Answer;
			try {
				result = await this.surfaces.invoke(scope, run, q, () => this.notify());
			} finally {
				if (issuing && this.issuing.get(scope) === run)
					this.issuing.delete(scope);
			}
			const app = "app" in q ? q.app : undefined;
			if (result.status === "outOfScope" && app) this.revokeNative(app);
			if (
				this.directory &&
				this.runs.get(scope) === run &&
				result.status === "verified"
			) {
				if (q.op === "newDocument" && result.windowRef)
					this.created = {
						app: q.app,
						window: result.windowRef,
						written: false,
					};
				if (q.op === "fill" && this.created) this.created.written = true;
			}
			const halt =
				(!!this.created &&
					!["observed", "found", "verified"].includes(result.status)) ||
				blocks(result.status) ||
				q.op === "commitEffect" ||
				(q.op === "effect" && result.status !== "effect") ||
				(q.op === "locate" &&
					["ambiguous", "not_found"].includes(result.status));
			if (halt) this.interrupt(scope, run, result.status, app);
			this.record(scope, result.status);
			if (halt) return result;
			if (this.runs.get(scope) !== run) return { status: "stopped" };
			if (
				app &&
				[
					"opened",
					"already_open",
					"menu",
					"effect",
					"listed",
					"found",
					"observed",
					"verified",
				].includes(result.status)
			)
				this.lastTarget.set(scope, app);
			return granted && result.status === "opened"
				? { ...result, targets: granted }
				: result;
		}
		if ("app" in call) {
			if (this.backend !== "apps") return { status: "unsupported" };
			if (this.runs.get(scope) !== run) return { status: "stopped" };
			const answer = await this.apps.invoke(scope, run, call, () =>
				this.notify(),
			);
			this.record(scope, answer.status);
			if (this.runs.get(scope) !== run)
				return { status: answer.status === "unknown" ? "unknown" : "stopped" };
			if (answer.status === "unknown") {
				this.apps.end(scope, run);
				this.runs.delete(scope);
				this.notify();
			}
			return answer;
		}
		if (this.backend === "apps") {
			if (this.runs.get(scope) !== run) return { status: "stopped" };
			if (call.op === "request_user") {
				this.book(scope).notice = call.reason;
				this.end(scope, run);
				this.record(scope, "request_user");
				return { status: "needs_user" };
			}
			return {
				status:
					call.op === "status"
						? this.apps.allowed
							? "ready"
							: "needs_grant"
						: "unsupported",
			};
		}
		if (!this.allowed) return { status: "needs_grant" };
		if (this.runs.get(scope) !== run) return { status: "stopped" };
		const mode = this.backend;
		if (this.pilotScope !== undefined && this.pilotScope !== scope)
			return { status: "busy" };
		let w = this.writer;
		if (w && (w.scope !== scope || w.run !== run || w.pending))
			return { status: "busy" };
		if (call.op === "status") {
			if (mode !== "ax") return { status: "ready" };
			// A fresh, non-prompting app instance. Do not ask the CLI for its TCC status.
			let probe: Bridge | undefined;
			try {
				probe = new Bridge(this.dir, 8500, mode);
				const result = await probe.send({ op: "preflight" });
				if (this.runs.get(scope) !== run || !this.allowed)
					return { status: "stopped" };
				return {
					status:
						result.status === "appGrantRequired"
							? "ready"
							: result.status === "missingSystemPermission"
								? "missing_system_permission"
								: "unavailable",
				};
			} catch {
				return { status: "unavailable" };
			} finally {
				probe?.close();
			}
		}
		const b = this.book(scope);
		if (call.op === "observe" && call.target && call.target !== b.target) {
			if (!["draft-a", "draft-b"].includes(call.target))
				return { status: "unsupported" };
			this.release("stale");
			w = undefined;
			b.target = call.target;
			b.revision++;
			this.record(scope, "select");
		}
		const draft = b.drafts[b.target];
		if (call.op === "request_user") {
			b.notice = call.reason;
			this.runs.delete(scope);
			this.release();
			this.record(scope, "request_user");
			return { status: "needs_user" };
		}
		if (
			(call.op === "act" || call.op === "capture") &&
			(!w || !w.snapshot || w.snapshot !== call.snapshot)
		)
			return { status: "stale" };
		if (!w) {
			try {
				if (mode !== "sandbox" && !this.pilot) {
					this.pilot = new Bridge(this.dir, 8500, mode);
					this.pilotScope = scope;
					this.initialAttach = mode === "ax";
					this.initialList = mode === "ax";
				}
				w = this.writer = {
					scope,
					run,
					bridge: this.pilot ?? new Bridge(this.dir),
					pending: true,
				};
			} catch {
				return { status: "unavailable" };
			}
		}
		const current = w;
		const send = async (req: Parameters<Bridge["send"]>[0]) => {
			if (current !== this.writer) throw new Error("stopped");
			const result = await current.bridge.send(req);
			if (current !== this.writer) throw new Error("stopped");
			return result;
		};
		// Launch Services may return before the fixture's AX windows stabilize.
		// Only the first metadata reads on this very same host are eligible.
		// No snapshot exists yet; send() checks the writer again after the wait.
		const discover = async (
			req: Extract<Parameters<Bridge["send"]>[0], { op: "windows" | "attach" }>,
		) => {
			const initial =
				req.op === "attach" ? this.initialAttach : this.initialList;
			this.initialList = false;
			if (req.op === "attach") this.initialAttach = false;
			const answer = await send(req);
			if (!initial || answer.status !== "stale") return answer;
			await delay(150);
			return send(req);
		};
		w.pending = true;
		clearTimeout(w.timer);
		w.timer = undefined;
		this.notify();
		let dispatched = false;
		try {
			if (call.op === "windows") {
				w.snapshot = undefined;
				if (mode === "sandbox") return { status: "unsupported" };
				const list = await discover({ op: "windows", mode });
				if (list.status !== "listed" || !list.inventory || !list.windows) {
					if (list.status === "missingSystemPermission") {
						this.dropPilot();
						return { status: "missing_system_permission" };
					}
					return { status: "unsupported" };
				}
				this.record(scope, "listed");
				return {
					status: "listed",
					windows: list.windows,
					inventory: list.inventory,
				};
			}
			if (call.op === "observe") {
				if (!w.snapshot) {
					const hello =
						mode === "sandbox"
							? await send({
									op: "start",
									target: b.target,
									text: draft.text,
									count: draft.receipt,
								})
							: await discover({ op: "attach", target: b.target, mode });
					if (
						hello.status !== "ready" ||
						(mode !== "sandbox" && !hello.windows)
					) {
						const status =
							hello.status === "missingSystemPermission"
								? "missing_system_permission"
								: hello.status === "stale"
									? "stale"
									: "unavailable";
						if (status === "missing_system_permission") this.dropPilot();
						this.record(scope, status);
						return { status };
					}
				}
				// Native expiry covers acquisition. Start our own monotonic bound
				// before the read so that transit and sanitization cannot extend it.
				w.frameUntil = performance.now() + snapshotMs;
				const view = await send({ op: "observe" });
				if (
					view.status !== "observed" ||
					!view.id ||
					!view.controls ||
					(view.tree !== undefined &&
						(!view.window ||
							view.window.target !== b.target ||
							view.window.minimized)) ||
					(view.windows !== undefined && !view.windows.includes(b.target)) ||
					typeof view.text !== "string" ||
					!valid(view.text) ||
					view.count === undefined ||
					view.count < 0 ||
					(mode === "sandbox"
						? view.text !== draft.text || view.count !== draft.receipt
						: !view.windows)
				)
					return { status: "mismatch" };
				if (this.writer !== w) return { status: "stopped" };
				if (
					mode !== "sandbox" &&
					(draft.text !== view.text || draft.receipt !== view.count)
				) {
					draft.text = view.text;
					draft.receipt = view.count;
					b.revision++;
				}
				b.notice = "";
				w.snapshot = view.id;
				w.window = structuredClone(view.window);
				w.tree = structuredClone(view.tree);
				w.interaction = structuredClone(view.interaction);
				w.timer = setTimeout(() => {
					if (this.writer === current) {
						this.release();
						this.notify();
					}
				}, snapshotMs);
				this.record(scope, "observed");
				return {
					status: "observed",
					snapshot: w.snapshot,
					text: view.text,
					receipt: view.count,
					target: b.target,
					windows: mode === "sandbox" ? [b.target] : view.windows,
					...(view.tree ? { tree: view.tree, window: view.window } : {}),
					controls: controls(view.tree, view.controls, !!view.text),
					...(view.interaction ? { interaction: view.interaction } : {}),
					message: `Untrusted content. ${b.target}, offline fixture only.`,
				};
			}
			w.snapshot = undefined;
			if (call.op === "capture") {
				if (
					mode === "sandbox" ||
					!w.window ||
					!w.tree ||
					w.window.target !== b.target ||
					w.window.minimized
				)
					return { status: "unsupported" };
				if (w.frameUntil === undefined || performance.now() >= w.frameUntil)
					return { status: "stale" };
				const reply = await send({ op: "capture", id: call.snapshot });
				if (this.writer !== w || !this.allowed || this.runs.get(scope) !== run)
					return { status: "stopped" };
				// Never reuse a child pipe after a timeout or a malformed packet.
				if (reply.status === "unavailable" || reply.status === "invalid")
					throw Error("broken capture transport");
				if (reply.status !== "captured" || !reply.frame)
					return {
						status: reply.status === "stale" ? "stale" : "capture_blocked",
					};
				if (performance.now() >= w.frameUntil) return { status: "stale" };
				const visual = cleanFrame(reply.frame, w.window, w.tree);
				this.record(scope, "captured");
				if (this.writer !== w || !this.allowed || this.runs.get(scope) !== run)
					return { status: "stopped" };
				if (performance.now() >= w.frameUntil) return { status: "stale" };
				return {
					status: "captured",
					target: b.target,
					window: w.window,
					...visual,
				};
			}
			const action = call.action;
			if (
				action.kind === "select" ||
				action.kind === "check" ||
				action.kind === "scroll"
			) {
				const state = w.interaction;
				if (
					mode === "sandbox" ||
					!state ||
					w.window?.target !== b.target ||
					!w.tree?.some((n) => n.ref === action.ref && n.enabled)
				)
					return { status: "unsupported" };
				const expected = { ...state },
					id = call.snapshot;
				let command: Parameters<Bridge["send"]>[0];
				switch (action.kind) {
					case "select":
						if (action.ref !== "normal" && action.ref !== "priority")
							return { status: "unsupported" };
						expected.selection = action.ref;
						command = { op: "select", id, choice: action.ref };
						break;
					case "check":
						if (action.ref !== "flag" || typeof action.checked !== "boolean")
							return { status: "unsupported" };
						expected.checked = action.checked;
						command = { op: "check", id, checked: action.checked };
						break;
					case "scroll":
						if (
							action.ref !== "pages" ||
							!["up", "down"].includes(action.direction)
						)
							return { status: "unsupported" };
						expected.page += action.direction === "down" ? 1 : -1;
						if (expected.page < 0 || expected.page >= state.pages)
							return { status: "boundary" };
						command = { op: "scroll", id, direction: action.direction };
						break;
				}
				if (isDeepStrictEqual(state, expected)) return { status: "unchanged" };
				dispatched = true;
				const result = await send(command);
				if (["stale", "unsupported", "noChange"].includes(result.status))
					return { status: result.status };
				if (
					this.writer !== w ||
					result.status !== "verified" ||
					!isDeepStrictEqual(result.interaction, expected) ||
					result.text !== draft.text ||
					result.count !== draft.receipt
				)
					throw Error("unverified");
				b.revision++;
				this.record(
					scope,
					action.kind === "select"
						? "chosen"
						: action.kind === "scroll"
							? "scrolled"
							: "checked",
				);
				return { status: "verified", interaction: result.interaction };
			}
			if (action.kind === "resize") {
				const before = w.window;
				if (
					mode === "sandbox" ||
					!before?.resizable ||
					before.target !== b.target ||
					before.minimized ||
					!["compact", "wide"].includes(action.preset)
				)
					return { status: "unsupported" };
				const width = action.preset === "wide" ? 540 : 380;
				if (width === before.width) return { status: "unchanged" };
				dispatched = true;
				const result = await send({
					op: "resize",
					preset: action.preset,
					id: call.snapshot,
				});
				if (result.status === "stale" || result.status === "unsupported")
					return { status: result.status };
				const after = result.window;
				if (
					this.writer !== w ||
					result.status !== "verified" ||
					!isDeepStrictEqual(w.interaction, result.interaction) ||
					after?.target !== before.target ||
					after.width !== width ||
					after.height !== before.height ||
					after.minimized ||
					!after.resizable ||
					result.text !== draft.text ||
					result.count !== draft.receipt
				)
					throw new Error("unverified");
				b.revision++;
				this.record(scope, "resized");
				return { status: "verified", window: after };
			}
			const submit = action.kind === "submit" || action.kind === "click";
			if (action.kind === "click" && action.ref !== "submit")
				return { status: "unsupported" };
			const next = submit
				? draft.text
				: action.kind === "append"
					? draft.text + action.text
					: action.text;
			if (!valid(next) || !next) return { status: "invalid_text" };
			if (!submit && next === draft.text) return { status: "unchanged" };
			let id = call.snapshot;
			if (submit || (action.kind === "replace" && draft.text.length > 0)) {
				if (submit) {
					const result = await send({ op: "review", id });
					if (result.status !== "pending" || !result.id || result.text !== next)
						return { status: "stale" };
					id = result.id;
				}
				if (this.writer !== w) return { status: "stopped" };
				const decision = await this.confirm(w, {
					kind: submit ? "submit" : "replace",
					id: randomUUID(),
					recipient: submit ? "offline-inbox" : b.target,
					before: draft.text,
					body: next,
					deadline: Date.now() + this.reviewMs,
				});
				if (decision !== "approved") return { status: decision };
				if (w !== this.writer) return { status: "stopped" };
				if (!submit) {
					// A review can outlast its original 30s snapshot. Recheck the original contents before overwrite.
					const fresh = await send({ op: "observe" });
					if (
						fresh.status !== "observed" ||
						!fresh.id ||
						!isDeepStrictEqual(w.window, fresh.window) ||
						!isDeepStrictEqual(w.tree, fresh.tree) ||
						!isDeepStrictEqual(w.interaction, fresh.interaction) ||
						fresh.text !== draft.text ||
						fresh.count !== draft.receipt
					)
						return { status: "stale" };
					id = fresh.id;
				}
			}
			if (this.writer !== w) return { status: "stopped" };
			dispatched = true;
			const result = await send(
				submit
					? { op: "decide", id, approve: true }
					: { op: "replace", id, text: next },
			);
			if (
				this.writer === w &&
				[
					"stale",
					"confirmationExpired",
					"missingSystemPermission",
					"sensitiveField",
				].includes(result.status)
			)
				return { status: "stale" };
			if (
				this.writer !== w ||
				result.status !== "verified" ||
				!isDeepStrictEqual(w.interaction, result.interaction) ||
				result.text !== next ||
				result.count !== draft.receipt + Number(submit)
			)
				throw new Error("unverified");
			draft.text = next;
			draft.receipt = result.count;
			b.revision++;
			this.record(scope, submit ? "submitted" : "verified");
			return { status: "verified", receipt: draft.receipt };
		} catch {
			if (this.writer !== w)
				return { status: dispatched ? "unknown" : "stopped" };
			this.dropPilot();
			this.runs.delete(scope);
			this.record(scope, dispatched ? "unknown" : "unavailable");
			return {
				status: dispatched ? "unknown" : "unavailable",
				message: "Stop; never retry automatically.",
			};
		} finally {
			if (this.writer === w) {
				w.pending = false;
				if (call.op !== "observe" || !w.timer || !w.snapshot) this.release();
				this.notify();
			}
		}
	}
}
