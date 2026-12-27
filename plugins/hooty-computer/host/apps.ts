import {
	appNames,
	type AppName,
	type AppCall,
	type Answer,
} from "../contract.ts";
import { Bridge, installed, appFailures } from "./bridge.ts";

type Channel = {
	bridge: Bridge;
	scope: string;
	launched: boolean;
	expected: string;
};
type Task = { scope: string; run: string; app: AppName; bridge: Bridge };
const lab = "boop-lab";
// Isolated native profile. A grant names exactly one application, not every
// application in the catalog. Discovery never enumerates the owner's desktop.
export class Applications {
	private readonly permits = new Set<AppName>();
	private readonly states = new Map<AppName, string>();
	private channel?: Channel;
	private task?: Task;
	private receipt?: { scope: string; run: string; id: string; until: number };
	private dir: string;
	constructor(dir: string) {
		this.dir = dir;
	}
	get pending() {
		return this.task?.scope;
	}
	get allowed() {
		return this.permits.size > 0;
	}
	rows() {
		return appNames.map((app) => ({
			app,
			granted: this.permits.has(app),
			state: this.states.get(app) ?? "unchecked",
		}));
	}
	grant(app: AppName) {
		if (!appNames.includes(app) || !installed(this.dir, "apps"))
			return "unavailable";
		this.permits.add(app);
		return "ok";
	}
	private drop() {
		this.channel?.bridge.close();
		this.channel = undefined;
		this.receipt = undefined;
		this.states.delete(lab);
	}
	end(scope: string, run?: string) {
		if (this.receipt?.scope === scope && (!run || this.receipt.run === run))
			this.receipt = undefined;
		if (this.task?.scope === scope && (!run || this.task.run === run)) {
			const task = this.task;
			this.task = undefined;
			if (this.channel?.bridge === task.bridge) this.drop();
			else task.bridge.close();
		}
	}
	revoke(app?: AppName) {
		if (this.task && (!app || this.task.app === app)) this.end(this.task.scope);
		if (!app || app === lab) this.drop();
		if (app) {
			this.permits.delete(app);
			this.states.delete(app);
		} else {
			this.permits.clear();
			this.states.clear();
		}
	}
	async invoke(
		scope: string,
		run: string,
		call: AppCall,
		notify: () => void,
	): Promise<Answer> {
		const { app, op } = call;
		if (!["discover", "launch", "editor", "fill"].includes(op))
			return { status: "unsupported" };
		if (!appNames.includes(app) || (op !== "discover" && app !== lab))
			return { status: "unsupported" };
		if (!this.permits.has(app)) return { status: "needs_grant", app };
		if (
			this.task ||
			(app === lab && this.channel && scope !== this.channel.scope)
		)
			return { status: "busy" };
		const receipt = this.receipt;
		this.receipt = undefined;
		if (op === "fill") {
			if (
				!receipt ||
				receipt.scope !== scope ||
				receipt.run !== run ||
				receipt.id !== call.snapshot ||
				receipt.until <= performance.now()
			)
				return { status: "stale" };
			if (
				!call.text.isWellFormed() ||
				!call.text ||
				Buffer.byteLength(call.text) > 1024 ||
				/[\p{Cc}]/u.test(call.text.replaceAll("\n", ""))
			)
				return { status: "invalid_text" };
		}
		const live = app === lab ? this.channel : undefined;
		if (op !== "discover" && !live) return { status: "discover_first" };
		if ((op === "editor" || op === "fill") && !live?.launched)
			return { status: "launch_first" };
		let bridge: Bridge;
		try {
			bridge = live?.bridge ?? new Bridge(this.dir, 9000, "apps");
		} catch {
			return { status: "unavailable" };
		}
		const task = { scope, run, app, bridge };
		this.task = task;
		const current = () => this.task === task && this.permits.has(app);
		const uncertain = op === "fill" || op === "launch";
		let dispatched = false;
		try {
			notify();
			if (!current()) return { status: "stopped" };
			dispatched = uncertain;
			const response = await bridge.send(
				call.op === "discover"
					? { op: "discover", app }
					: call.op === "fill"
						? { op: "fill", app: lab, id: call.snapshot, text: call.text }
						: { op: call.op === "editor" ? "inspect" : "launch", app: lab },
			);
			if (!current()) return { status: dispatched ? "unknown" : "stopped" };
			const { status, id, text } = response;
			if (appFailures.has(status)) {
				const code =
					status === "missingSystemPermission"
						? "missing_system_permission"
						: status === "invalidText"
							? "invalid_text"
							: status === "outOfScope" || status === "sensitiveField"
								? "unsupported"
								: status;
				if (["not_found", "ambiguous", "untrusted"].includes(code))
					this.states.set(app, code);
				if (
					live &&
					[
						"unavailable",
						"unknown",
						"untrusted",
						"stale",
						"outOfScope",
						"sensitiveField",
					].includes(status)
				)
					this.drop();
				return { status: code, app };
			}
			if (op === "discover" && live) {
				if (status !== (live.launched ? "already_running" : "launchable"))
					throw Error("discovery mismatch");
				return { app, status };
			}
			if (
				op === "discover" &&
				status === (app === lab ? "launchable" : "detected")
			) {
				if (app === lab)
					this.channel = { bridge, scope, launched: false, expected: "" };
				this.states.set(app, status);
				return { app, status };
			}
			if (
				live &&
				op === "launch" &&
				status === (live.launched ? "already_running" : "launched")
			) {
				live.launched = true;
				this.states.set(lab, live.expected ? "verified" : "launched");
				return { app, status };
			}
			if (
				live &&
				op === "editor" &&
				status === "observed" &&
				text === live.expected &&
				!!id === !text
			) {
				if (id)
					this.receipt = { id, scope, run, until: performance.now() + 30_000 };
				return {
					app,
					status,
					text,
					editor: { role: "textArea", empty: !text, canFill: !!id },
					...(id ? { snapshot: id } : {}),
				};
			}
			if (
				live &&
				call.op === "fill" &&
				status === "verified" &&
				text === call.text &&
				!live.expected &&
				!id
			) {
				live.expected = call.text;
				this.states.set(lab, "verified");
				return { app, status };
			}
			throw Error("unexpected reply");
		} catch {
			const stopped = !current();
			if (this.channel?.bridge === bridge) this.drop();
			return {
				status: dispatched ? "unknown" : stopped ? "stopped" : "unavailable",
			};
		} finally {
			if (bridge !== this.channel?.bridge) bridge.close();
			if (this.task === task) this.task = undefined;
		}
	}
}
