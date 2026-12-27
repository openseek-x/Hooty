import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Answer, MacAction, NativeRequest } from "../contract.ts";
import { AccessRequests, type Authorize } from "./access.ts";
import { documentIssue, inspectionIssue } from "./interrupt.ts";

type View = NonNullable<Answer["surface"]>;
type Windows = NonNullable<Answer["nativeWindows"]>;
type DocumentCommand = NonNullable<Answer["commands"]>[number];
const newDocumentLabels = new Set([
	"New",
	"New Document",
	"New Blank Document",
	"新建",
	"新建文稿",
	"新建文档",
	"新建空白文稿",
	"新建空白文档",
	"新增",
	"新增文件",
	"新增空白文件",
]);
function menuEntry(item: unknown): item is DocumentCommand {
	return (
		only(item, ["ref", "operation", "label"]) &&
		token(item.ref) &&
		item.operation === "newDocument" &&
		safeLabel(item.label, 96) &&
		newDocumentLabels.has(item.label)
	);
}
type Effect = NonNullable<Answer["effect"]>;
type Command =
	| { op: "release" }
	| { op: "capture"; window: string }
	| { op: "act"; window?: string; snapshot?: string; action: MacAction }
	| { op: "effect"; window: string; operation: Effect["operation"] }
	| {
			op: "commitEffect";
			operation: Effect["operation"];
			snapshot: string;
			ref: string;
	  }
	| { op: "menu" }
	| { op: "newDocument"; snapshot: string; ref: string }
	| { op: "windows" }
	| { op: "observe"; window: string }
	| { op: "fill" | "replace"; snapshot: string; ref: string; text: string }
	| { op: "select"; snapshot: string; ref: string }
	| { op: "scroll"; snapshot: string; ref: string; direction: "up" | "down" }
	| { op: "check"; snapshot: string; ref: string; checked: boolean };
// Implemented by the trusted host. Never accept a launch path, PID, raw AX
// target, callback or registration from a caller of a model or panel RPC.
export interface SurfacePort {
	readonly inventoryOnly?: boolean;
	readonly closed?: boolean;
	send(command: Command): Promise<unknown>;
	close(): void;
}
type Target = {
	name: string;
	open: () => SurfacePort;
	verify: () => void;
	authorize?: Authorize;
	sessionBound?: boolean;
	previous?: string;
	reserved?: { scope: string; run: string; port: SurfacePort };
	granted: boolean;
	users: Map<string, string>;
	live?: { scope: string; port: SurfacePort; windows: Set<string> };
};
const containers = new Set([
	"window",
	"group",
	"radioGroup",
	"scrollArea",
	"list",
	"table",
	"row",
	"toolbar",
	"splitGroup",
]);
const roles = new Set([
	...containers,
	"textField",
	"textArea",
	"button",
	"label",
	"checkBox",
	"radioButton",
	"slider",
	"image",
	"link",
	"popup",
	"scrollBar",
	"decoration",
]);
const token = (x: unknown): x is string =>
	typeof x === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
function only(x: unknown, keys: string[]): x is Record<string, unknown> {
	return (
		!!x &&
		typeof x === "object" &&
		!Array.isArray(x) &&
		Object.keys(x).every((k) => keys.includes(k))
	);
}
const safeLabel = (x: unknown, max: number): x is string =>
	typeof x === "string" &&
	x.isWellFormed() &&
	!!x &&
	Buffer.byteLength(x) <= max &&
	!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x);
function inventory(w: unknown): w is Windows {
	if (!Array.isArray(w) || w.length > 16) return false;
	const refs = new Set<string>();
	for (const v of w) {
		if (
			!only(v, ["ref", "width", "height", "minimized"]) ||
			!token(v.ref) ||
			refs.has(v.ref) ||
			typeof v.minimized !== "boolean" ||
			![v.width, v.height].every(
				(n) =>
					typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 16384,
			)
		)
			return false;
		refs.add(v.ref);
	}
	return true;
}
export function surfaceView(x: unknown, window: string): x is View {
	if (
		!only(x, ["window", "snapshot", "nodes"]) ||
		x.window !== window ||
		!token(x.window) ||
		!token(x.snapshot) ||
		x.snapshot === window ||
		!Array.isArray(x.nodes) ||
		!x.nodes.length ||
		x.nodes.length > 128
	)
		return false;
	const refs = new Set<string>([x.window, x.snapshot]);
	const stack: number[] = [];
	for (const [i, n] of x.nodes.entries()) {
		if (
			!only(n, [
				"parent",
				"role",
				"label",
				"enabled",
				"empty",
				"checked",
				"selected",
				"position",
				"ref",
				"operation",
			]) ||
			typeof n.role !== "string" ||
			!roles.has(n.role) ||
			!Number.isInteger(n.parent)
		)
			return false;
		if (i === 0) {
			if (n.role !== "window" || n.parent !== -1) return false;
		} else {
			while (stack.length && stack.at(-1) !== n.parent) stack.pop();
			if (!stack.length || stack.length > 12 || n.role === "window")
				return false;
		}
		if (containers.has(n.role)) stack.push(i);
		const field = n.role === "textField" || n.role === "textArea";
		const toggle = n.role === "checkBox" || n.role === "button";
		const choice = n.role === "radioButton" || n.role === "row";
		const bar = n.role === "scrollBar";
		if (
			n.label !== undefined &&
			(!safeLabel(n.label, 256) || (!field && !toggle && !choice && !bar))
		)
			return false;
		if (n.enabled !== undefined && typeof n.enabled !== "boolean") return false;
		if (n.empty !== undefined && (!field || typeof n.empty !== "boolean"))
			return false;
		if (n.checked !== undefined && (!toggle || typeof n.checked !== "boolean"))
			return false;
		if (
			n.selected !== undefined &&
			(!choice || typeof n.selected !== "boolean")
		)
			return false;
		if (
			n.position !== undefined &&
			(!bar ||
				typeof n.position !== "number" ||
				!Number.isInteger(n.position) ||
				n.position < 0 ||
				n.position > 100)
		)
			return false;
		if (n.ref === undefined) {
			if (n.operation !== undefined) return false;
			continue;
		}
		if (!token(n.ref) || refs.has(n.ref) || n.enabled === false) return false;
		refs.add(n.ref);
		if (
			(n.operation === "fill" || n.operation === "replace") &&
			field &&
			n.empty === (n.operation === "fill") &&
			(n.enabled === true || n.role === "textArea")
		)
			continue;
		if (
			n.operation === "check" &&
			toggle &&
			n.enabled === true &&
			typeof n.checked === "boolean"
		)
			continue;
		if (
			n.operation === "select" &&
			choice &&
			n.enabled === true &&
			typeof n.selected === "boolean"
		) {
			if (
				n.role === "row" &&
				(!n.label ||
					!["list", "table"].includes(x.nodes[n.parent as number]?.role))
			)
				return false;
			continue;
		}
		if (
			n.operation === "scroll" &&
			bar &&
			n.enabled === true &&
			n.position !== undefined
		)
			continue;
		return false;
	}
	return true;
}
const connectionRefusals = new Set([
	"windowBlocked",
	"windowsUnavailable",
	"instanceUnavailable",
]);
const refusals = new Set([
	"actionDeclined",
	"actionNotVisible",
	"actionExpired",
	"confirmationExpired",
	"foreground",
	"permissionRevoked",
	"stale",
	"unsupported",
	"stopped",
	"noChange",
	"unavailable",
	"outOfScope",
	"sensitiveField",
	"labelUnavailable",
	"invalidText",
	"missingSystemPermission",
	"busy",
]);
export class Surfaces {
	private access: AccessRequests;
	constructor(
		timeout: number,
		refused: (scope: string, run: string, status: string, app: string) => void,
	) {
		this.access = new AccessRequests(timeout, refused);
	}
	private targets = new Map<string, Target>();
	private task?: {
		scope: string;
		run: string;
		target: Target;
		port: SurfacePort;
	};
	private receipts = new Map<
		string,
		{
			app: string;
			run: string;
			snapshot: string;
			offers: View["nodes"];
			command?: { ref: string; retired: Set<string> };
			effect?: Effect;
			until: number;
		}
	>();
	get active() {
		return this.targets.size > 0;
	}
	get pending() {
		return this.task?.scope ?? this.access.scope;
	}
	private clearDisconnected() {
		// A grant tied to an OS dialog dies with that connection, even if
		// the peer exited between turns. Never report an idle dead port as
		// already open or attempt to start a new process on its authority.
		for (const t of [...this.targets.values()]) {
			if (!t.sessionBound || !t.granted || this.task?.target === t) continue;
			if (t.live?.port.closed || t.reserved?.port.closed) this.close(t);
		}
	}
	get allowed() {
		this.clearDisconnected();
		return [...this.targets.values()].some((t) => t.granted);
	}
	register(
		name: string,
		open: () => SurfacePort,
		verify: () => void = () => {},
		authorize?: Authorize,
	) {
		if (
			!safeLabel(name, 80) ||
			this.targets.size >= 16 ||
			name.trim() !== name ||
			this.rows().some(
				(r) =>
					r.name.normalize("NFC").toLowerCase() ===
					name.normalize("NFC").toLowerCase(),
			)
		)
			throw Error("invalid target");
		const id = randomUUID();
		this.targets.set(id, {
			name,
			open,
			verify,
			authorize,
			granted: false,
			users: new Map(),
		});
		return id;
	}
	rows() {
		this.clearDisconnected();
		return [...this.targets].map(([app, t]) => ({
			app,
			name: t.name,
			granted: t.granted,
		}));
	}
	private validChoice({ app, name }: { app: string; name: string }) {
		const target = this.targets.get(app);
		if (!target || target.granted || target.name !== name) return false;
		try {
			target.verify();
			return true;
		} catch {
			return false;
		}
	}
	resume(scope: string, run: string, app: string): Answer {
		if (this.pending) return { status: "busy" };
		this.clearDisconnected();
		// A failed connection can supply a fresh candidate for the same
		// identity, never a live grant via its retired execution token.
		const id = this.targets.has(app)
			? app
			: [...this.targets].find(
					([, t]) => !t.granted && t.previous === app,
				)?.[0];
		if (!id) return { status: "no_checkpoint" };
		const target = this.targets.get(id);
		if (!target) return { status: "no_checkpoint" };
		app = id;
		try {
			target.verify();
		} catch {
			return { status: "outOfScope" };
		}
		return this.access.candidates(scope, run, [
			{ app, name: target.name, granted: target.granted },
		]);
	}
	authorize(scope: string, run: string, candidate: string, reason: string) {
		if (this.task) return { status: "busy" };
		this.receipts.delete(scope);
		return this.access.ask(
			scope,
			run,
			candidate,
			reason,
			(entry) => this.validChoice(entry),
			async ({ app, name }, why, signal) => {
				const local = this.targets.get(app)?.authorize;
				return local
					? local(name, why, signal)
					: { status: "permission_unavailable" };
			},
			({ app }, port) => {
				const t = this.targets.get(app);
				if (!t) {
					port?.close();
					throw Error("target lost");
				}
				if (port) {
					t.sessionBound = true;
					t.reserved = { scope, run, port };
				}
				t.previous = undefined;
				t.granted = true;
				t.users.set(scope, run);
			},
		);
	}
	private close(t: Target) {
		if (t.granted && t.sessionBound) {
			const entry = [...this.targets].find(([, target]) => t === target);
			if (entry) {
				const [id] = entry;
				this.targets.delete(id);
				for (const [scope, receipt] of this.receipts)
					if (receipt.app === id) this.receipts.delete(scope);
				t.previous = id;
				this.targets.set(randomUUID(), t);
			}
			t.granted = false;
		}
		t.reserved?.port.close();
		t.reserved = undefined;
		const port = t.live?.port;
		t.live = undefined;
		port?.close();
	}
	end(scope: string, run?: string) {
		this.access.end(scope, run);
		if (!run || this.receipts.get(scope)?.run === run)
			this.receipts.delete(scope);
		for (const t of this.targets.values()) {
			if (t.reserved?.scope === scope && (!run || t.reserved.run === run)) {
				this.close(t);
			}
			if (t.live?.scope === scope && (!run || t.users.get(scope) === run))
				t.live.windows.clear();
			if (!run || t.users.get(scope) === run) t.users.delete(scope);
		}
		if (this.task?.scope === scope && (!run || run === this.task.run)) {
			const old = this.task;
			this.task = undefined;
			this.close(old.target);
		}
	}
	revoke(app?: string) {
		this.access.revoke(app);
		const affected = new Map<string, string>();
		for (const [id, t] of [...this.targets]) {
			if (app !== undefined && app !== id) continue;
			if (t.granted) {
				// A later approval for this same identity must never reactivate an
				// old model capability, panel button or unconsumed receipt.
				this.targets.delete(id);
				this.targets.set(randomUUID(), t);
			}
			t.granted = false;
			t.previous = undefined;
			for (const [scope, run] of t.users) affected.set(scope, run);
			this.close(t);
		}
		for (const [scope, run] of affected) this.end(scope, run);
		return affected;
	}
	reset() {
		this.revoke();
		this.targets.clear();
		this.receipts.clear();
	}
	async invoke(
		scope: string,
		run: string,
		q: Exclude<NativeRequest, { candidate: string } | { op: "resume" }>,
		notify: () => void,
	): Promise<Answer> {
		if (!this.active) return { status: "unsupported" };
		if (this.access.scope) return { status: "busy" };
		this.clearDisconnected();
		if (q.op === "candidates")
			return this.access.candidates(scope, run, this.rows(), q.query);
		if (q.op === "apps") {
			const targets = this.rows()
				.filter((t) => t.granted)
				.map(({ app, name }) => ({ app, name }));
			return targets.length
				? { status: "listed", targets }
				: { status: "needs_grant" };
		}
		const { app } = q,
			t = this.targets.get(app);
		if (!t?.granted) {
			if ([...this.targets.values()].some((target) => target.previous === app))
				return { status: "connection_lost" };
			return { status: "needs_grant" };
		}
		if (
			this.task ||
			(t.reserved && (t.reserved.scope !== scope || t.reserved.run !== run)) ||
			(t.live && t.live.scope !== scope)
		)
			return { status: "busy" };
		t.users.set(scope, run);
		// Revalidate even when reusing a grant. Once connected, the native
		// driver additionally verifies live process identity on every operation.
		if (q.op === "open") {
			try {
				t.verify();
			} catch {
				return { status: "outOfScope" };
			}
			if (t.live) return { status: "already_open" };
		}
		const receipt = this.receipts.get(scope);
		this.receipts.delete(scope);
		let cmd: Command;
		let retired: Set<string> | undefined;
		if ("snapshot" in q) {
			if (
				!receipt ||
				receipt.run !== run ||
				receipt.app !== app ||
				receipt.snapshot !== q.snapshot ||
				performance.now() >= receipt.until
			)
				return { status: "stale" };
			if (q.op === "commitEffect") {
				if (
					!receipt.effect ||
					receipt.effect.ref !== q.ref ||
					receipt.effect.operation !== q.operation
				)
					return { status: "stale" };
				cmd = {
					op: q.op,
					operation: q.operation,
					ref: q.ref,
					snapshot: q.snapshot,
				};
			} else if (q.op === "newDocument") {
				if (!receipt.command || receipt.command.ref !== q.ref)
					return { status: "stale" };
				cmd = { op: q.op, snapshot: q.snapshot, ref: q.ref };
			} else {
				const n = receipt.offers.find(
					(n) => n.ref === q.ref && n.operation === q.op,
				);
				if (!n) return { status: "stale" };
				if (q.op === "fill" || q.op === "replace") {
					if (
						!q.text ||
						!q.text.isWellFormed() ||
						Buffer.byteLength(q.text) > 1024 ||
						/[\p{Cc}\p{Cf}]/u.test(q.text.replaceAll("\n", ""))
					)
						return { status: "invalid_text" };
					cmd = { op: q.op, snapshot: q.snapshot, ref: q.ref, text: q.text };
				} else if (q.op === "scroll") {
					if (q.direction !== "up" && q.direction !== "down")
						return { status: "unsupported" };
					if (n.position === (q.direction === "up" ? 0 : 100))
						return { status: "unchanged" };
					cmd = {
						op: q.op,
						snapshot: q.snapshot,
						ref: q.ref,
						direction: q.direction,
					};
				} else if (q.op === "select") {
					if (n.selected) return { status: "unchanged" };
					cmd = { op: q.op, snapshot: q.snapshot, ref: q.ref };
				} else {
					if (typeof q.checked !== "boolean") return { status: "unsupported" };
					if (n.checked === q.checked) return { status: "unchanged" };
					cmd = {
						op: q.op,
						snapshot: q.snapshot,
						ref: q.ref,
						checked: q.checked,
					};
				}
			}
		} else if (q.op === "effect") {
			if (
				!["send", "publish", "delete"].includes(q.operation) ||
				!t.live?.windows.has(q.window)
			)
				return { status: "stale" };
			cmd = { op: q.op, operation: q.operation, window: q.window };
		} else if (q.op === "menu") {
			cmd = { op: "menu" };
			retired = new Set(t.live?.windows);
			if (receipt?.command && receipt.app === app && receipt.run === run)
				for (const old of receipt.command.retired) retired.add(old);
			t.live?.windows.clear();
		} else if (q.op === "locate") {
			if (q.label !== undefined && !safeLabel(q.label, 256))
				return { status: "invalid_text" };
			cmd = { op: "windows" };
		} else if (q.op === "observe" || q.op === "find") {
			if (q.op === "find" && q.label !== undefined && !safeLabel(q.label, 256))
				return { status: "invalid_text" };
			if (!t.live?.windows.has(q.window)) return { status: "stale" };
			cmd = { op: "observe", window: q.window };
		} else if (q.op === "windows" || q.op === "open") cmd = { op: "windows" };
		else return { status: "unsupported" };
		if (!t.live) {
			if (q.op !== "open") return { status: "open_first" };
			try {
				t.live = {
					scope,
					port: t.reserved?.port ?? t.open(),
					windows: new Set(),
				};
				t.reserved = undefined;
			} catch {
				return { status: "unknown" };
			}
		}
		const live = t.live;
		const job = { scope, run, target: t, port: live.port };
		this.task = job;
		const current = () => this.task === job && live === t.live && t.granted;
		let dispatched = q.op === "open";
		try {
			notify();
			if (!current()) return { status: dispatched ? "unknown" : "stopped" };
			dispatched ||= "snapshot" in q;
			if (q.op === "locate") {
				const located = await locate(live.port, q, current);
				if (!current()) return { status: "stopped" };
				if (
					located.status === "found" &&
					located.windowRef &&
					located.snapshot &&
					located.match
				) {
					live.windows = new Set([located.windowRef]);
					this.receipts.set(scope, {
						app,
						run,
						snapshot: located.snapshot,
						offers: [structuredClone(located.match)],
						until: performance.now() + 30000,
					});
				} else {
					live.windows.clear();
					if (!["ambiguous", "not_found"].includes(located.status))
						this.close(t);
				}
				return located;
			}
			const answer = await live.port.send(cmd);
			if (!current()) return { status: dispatched ? "unknown" : "stopped" };
			if (
				only(answer, ["status"]) &&
				typeof answer.status === "string" &&
				q.op === "open" &&
				live.port.inventoryOnly === true &&
				(answer.status === "documentIdentity" || inspectionIssue(answer.status))
			) {
				this.close(t);
				return { status: answer.status };
			}
			if (
				only(answer, ["status"]) &&
				typeof answer.status === "string" &&
				(refusals.has(answer.status) ||
					((cmd.op === "observe" || cmd.op === "fill") &&
						documentIssue(answer.status)) ||
					(q.op === "open" && connectionRefusals.has(answer.status)))
			) {
				this.close(t);
				if (answer.status === "stale" && q.op !== "open")
					return { status: "interface_changed" };
				if (answer.status === "missingSystemPermission")
					return { status: "missing_system_permission" };
				if (
					q.op === "open" &&
					!connectionRefusals.has(answer.status) &&
					!["busy", "outOfScope", "foreground", "permissionRevoked"].includes(
						answer.status,
					)
				)
					return { status: "unknown" };
				return { status: answer.status };
			}
			if (
				cmd.op === "effect" &&
				only(answer, ["status", "snapshot", "ref", "operation"]) &&
				answer.status === "effect" &&
				answer.operation === cmd.operation &&
				token(answer.snapshot) &&
				token(answer.ref) &&
				new Set([answer.ref, answer.snapshot, cmd.window]).size === 3
			) {
				const effect = { ref: answer.ref, operation: cmd.operation };
				const snapshot = answer.snapshot;
				this.receipts.set(scope, {
					app,
					run,
					snapshot,
					offers: [],
					effect: { ...effect },
					until: performance.now() + 30000,
				});
				return { status: "effect", snapshot, effect };
			}
			if (cmd.op === "commitEffect") {
				// This is not a delivery report. Even the strongest result ends
				// the run; there is no auto-repeat after an external effect.
				if (only(answer, ["status"]) && answer.status === "interfaceConfirmed")
					return { status: "interfaceConfirmed" };
				throw Error("missing interface receipt");
			}
			if (cmd.op === "newDocument") {
				// A bare "verified" does not say which of several otherwise
				// indistinguishable editors was created. Never guess or retry.
				if (
					!only(answer, ["status", "windowRef"]) ||
					answer.status !== "verified" ||
					!token(answer.windowRef) ||
					answer.windowRef === cmd.ref ||
					answer.windowRef === cmd.snapshot ||
					receipt?.command?.retired.has(answer.windowRef)
				)
					throw Error("missing new window binding");
				live.windows = new Set([answer.windowRef]);
				return { status: "verified", windowRef: answer.windowRef };
			}
			if (
				cmd.op === "menu" &&
				only(answer, ["status", "snapshot", "commands"]) &&
				answer.status === "menu" &&
				token(answer.snapshot) &&
				Array.isArray(answer.commands) &&
				answer.commands.length <= 1
			) {
				const { commands, snapshot } = answer;
				if (!commands.length) return { status: "menuUnavailable" };
				const entry: unknown = commands[0];
				if (!menuEntry(entry) || entry.ref === snapshot)
					throw Error("invalid document command");
				this.receipts.set(scope, {
					run,
					app,
					snapshot,
					offers: [],
					command: { ref: entry.ref, retired: retired ?? new Set() },
					until: performance.now() + 30000,
				});
				return { status: "menu", commands: [entry], snapshot };
			}
			if (
				cmd.op === "windows" &&
				only(answer, ["status", "windows"]) &&
				answer.status === "listed" &&
				inventory(answer.windows)
			) {
				live.windows = new Set(
					answer.windows.filter((w) => !w.minimized).map((w) => w.ref),
				);
				return {
					status: q.op === "open" ? "opened" : "listed",
					nativeWindows: answer.windows,
				};
			}
			if (
				cmd.op === "observe" &&
				only(answer, ["status", "view"]) &&
				answer.status === "observed" &&
				surfaceView(answer.view, cmd.window)
			) {
				// Filter a single fresh observation, never search by fallback,
				// substring or list position. Only returned offers are usable.
				const { snapshot, nodes } = answer.view;
				let offers = nodes.filter((n) => n.ref !== undefined);
				if (q.op === "find") {
					const label = q.label?.normalize("NFC");
					offers = offers.filter(
						(n) =>
							n.operation === q.operation &&
							(q.role === undefined || n.role === q.role) &&
							(label === undefined || n.label?.normalize("NFC") === label),
					);
					if (offers.length !== 1)
						return { status: offers.length ? "ambiguous" : "not_found" };
				}
				if (offers.length)
					this.receipts.set(scope, {
						app,
						run,
						snapshot,
						offers: structuredClone(offers),
						until: performance.now() + 30000,
					});
				if (q.op === "find")
					return { status: "found", snapshot, match: offers[0] };
				return { status: "observed", surface: answer.view };
			}
			if (
				"snapshot" in cmd &&
				only(answer, ["status"]) &&
				answer.status === "verified"
			)
				return { status: "verified" };
			throw Error("unexpected surface reply");
		} catch {
			const interrupted = !current();
			if (t.live === live) this.close(t);
			return {
				status: dispatched
					? "unknown"
					: interrupted
						? "stopped"
						: "unavailable",
			};
		} finally {
			if (this.task === job) this.task = undefined;
		}
	}
}

// One writer holds the whole bounded search. Never discard an ambiguous
// window to select a convenient match elsewhere. No window titles or field
// contents are needed. The final observation replaces every intermediate ref.
async function locate(
	port: SurfacePort,
	query: Extract<NativeRequest, { op: "locate" }>,
	current: () => boolean,
): Promise<Answer> {
	const until = performance.now() + 8000;
	const usable = () => current() && performance.now() < until;
	const refused = (answer: unknown): Answer => {
		if (
			only(answer, ["status"]) &&
			typeof answer.status === "string" &&
			refusals.has(answer.status)
		) {
			if (answer.status === "missingSystemPermission")
				return { status: "missing_system_permission" };
			return {
				status: answer.status === "stale" ? "interface_changed" : answer.status,
			};
		}
		return { status: "unavailable" };
	};
	const list = await port.send({ op: "windows" });
	if (
		!only(list, ["status", "windows"]) ||
		list.status !== "listed" ||
		!inventory(list.windows)
	)
		return refused(list);
	const windows = list.windows;
	if (windows.some((w) => w.minimized)) return { status: "unsupported" };
	let hit: { window: string; shape: View["nodes"] } | undefined;
	const label = query.label?.normalize("NFC");
	for (let i = 0; i <= windows.length; i++) {
		if (!usable()) return { status: "unavailable" };
		const final = i === windows.length;
		const window = final ? hit?.window : windows[i].ref;
		if (!window) return { status: "not_found" };
		const answer = await port.send({ op: "observe", window });
		if (!usable()) return { status: "unavailable" };
		if (
			!only(answer, ["status", "view"]) ||
			answer.status !== "observed" ||
			!surfaceView(answer.view, window)
		)
			return refused(answer);
		const { snapshot, nodes } = answer.view;
		const matches = nodes.filter(
			(n) =>
				n.operation === query.operation &&
				(!query.role || query.role === n.role) &&
				(label === undefined || n.label?.normalize("NFC") === label),
		);
		if (matches.length > 1) return { status: "ambiguous" };
		// Swift encoders may vary JSON member order, not hierarchy or values.
		const shape = nodes.map(({ ref, ...node }) => node);
		if (final) {
			if (!hit || matches.length !== 1 || !isDeepStrictEqual(hit.shape, shape))
				return { status: "interface_changed" };
			return {
				status: "found",
				windowRef: window,
				snapshot,
				match: matches[0],
			};
		}
		if (matches.length) {
			if (hit) return { status: "ambiguous" };
			hit = { window, shape };
		}
	}
	return { status: "not_found" };
}
