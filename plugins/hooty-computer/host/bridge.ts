import type { AppName } from "../contract.ts";
import type { Frame } from "./frame.ts";
import {
	interaction,
	validBindings,
	type InteractionState,
	inventory,
	windowInfo,
	tree,
	ids,
	type WindowInfo,
	type WindowId,
	type Tree,
} from "./native.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

export const bridgePath = (dir: string) => join(dir, "hooty-computer-bridge");
export type Mode = "sandbox" | "rehearsal" | "ax" | "apps";
// The isolated legacy regression runner chooses a boot profile before the first grant. There is no
// model or panel API to change modes, and no fallback from native to in-process I/O.
export function profile(dir: string): Mode {
	for (const mode of ["apps", "ax", "rehearsal"] as const) {
		if (lstatSync(join(dir, `pilot-${mode}.app`), { throwIfNoEntry: false }))
			return mode;
	}
	return "sandbox";
}
function executable(dir: string, mode: Mode) {
	if (mode === "sandbox") return bridgePath(dir);
	const root = realpathSync(join(dir, `pilot-${mode}.app`));
	if (
		!root.endsWith(
			mode === "apps" ? "/Hooty App Pilot.app" : "/Hooty Computer Pilot.app",
		)
	)
		throw new Error("unknown pilot");
	return join(root, "Contents", "MacOS", "ComputerBridge");
}
export function installed(dir: string, mode = profile(dir)) {
	let path: string;
	try {
		path = executable(dir, mode);
	} catch {
		return false;
	}
	const file = lstatSync(path, { throwIfNoEntry: false });
	return (
		process.platform === "darwin" &&
		!!file?.isFile() &&
		file.uid === process.getuid?.() &&
		(file.mode & 0o122) === 0o100
	);
}
type Request =
	| { op: "discover"; app: AppName }
	| { op: "preflight" | "launch" | "inspect"; app: "boop-lab" }
	| { op: "fill"; app: "boop-lab"; id: string; text: string }
	| { op: "preflight" }
	| { op: "select"; id: string; choice: "normal" | "priority" }
	| { op: "check"; id: string; checked: boolean }
	| { op: "scroll"; id: string; direction: "up" | "down" }
	| { op: "windows"; mode: "rehearsal" | "ax" }
	| { op: "resize"; id: string; preset: "compact" | "wide" }
	| { op: "attach"; mode: "rehearsal" | "ax"; target: "draft-a" | "draft-b" }
	| { op: "start"; target: "draft-a" | "draft-b"; text: string; count: number }
	| { op: "observe" }
	| { op: "capture"; id: string }
	| { op: "review"; id: string }
	| { op: "decide"; id: string; approve: boolean }
	| { op: "replace"; id: string; text: string };
type Reply = {
	status: string;
	frame?: Frame;
	id?: string;
	text?: string;
	count?: number;
	controls?: string[];
	windows?: WindowId[];
	window?: WindowInfo;
	tree?: Tree;
	interaction?: InteractionState;
	inventory?: WindowInfo[];
};
export const appFailures: ReadonlySet<string> = new Set([
	"not_found",
	"ambiguous",
	"untrusted",
	"stale",
	"unsupported",
	"busy",
	"stopped",
	"invalidText",
	"missingSystemPermission",
	"outOfScope",
	"unavailable",
	"sensitiveField",
	"unknown",
]);
const appStates = new Set([
	"appGrantRequired",
	"launchable",
	"detected",
	"launched",
	"already_running",
]);
// The Boop adapter never returns a fixture tree, image, path or control ID.
// Only an empty, verified editor can carry a fresh one-use credential.
export function appReply(reply: Reply) {
	if (Object.keys(reply).some((k) => !["status", "id", "text"].includes(k)))
		return false;
	if (reply.status === "verified" || reply.status === "observed") {
		if (
			typeof reply.text !== "string" ||
			!reply.text.isWellFormed() ||
			Buffer.byteLength(reply.text) > 1024
		)
			return false;
		if (reply.text === "")
			return (
				reply.status === "observed" &&
				typeof reply.id === "string" &&
				/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
					reply.id,
				)
			);
		return reply.id === undefined;
	}
	return (
		(appFailures.has(reply.status) || appStates.has(reply.status)) &&
		reply.text === undefined &&
		reply.id === undefined
	);
}
export class Bridge {
	private child: ChildProcessWithoutNullStreams;
	private waiting?: {
		ok: (value: Reply) => void;
		fail: (error: Error) => void;
		alarm: NodeJS.Timeout;
	};
	private closed = false;
	private timeout: number;
	get inFlight() {
		return !!this.waiting;
	}
	constructor(dir: string, timeout = 3500, mode: Mode = "sandbox") {
		if (!installed(dir, mode)) throw new Error("unavailable");
		this.timeout = timeout;
		const child = spawn(
			executable(dir, mode),
			mode === "sandbox" ? [] : ["--relay"],
			{
				cwd: dir,
				env: { LANG: "en_US.UTF-8" },
				stdio: "pipe",
			},
		);
		this.child = child;
		child.stderr.resume();
		for (const source of [child, child.stdin, child.stdout, child.stderr])
			source.once("error", () => this.close());
		child.once("exit", () => this.close());
		let buffer = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			const pending = this.waiting;
			buffer += chunk;
			if (!pending || buffer.length > 110000) return this.close();
			const newline = buffer.indexOf("\n");
			if (newline === -1) return;
			if (newline !== buffer.length - 1) return this.close();
			try {
				const reply = JSON.parse(buffer);
				if (
					typeof reply.status !== "string" ||
					(mode === "apps" && !appReply(reply)) ||
					(reply.status === "captured"
						? !reply.frame || Object.keys(reply).length !== 2
						: reply.frame !== undefined) ||
					(reply.windows !== undefined && !ids(reply.windows)) ||
					(reply.window !== undefined && !windowInfo(reply.window)) ||
					(reply.tree !== undefined && !tree(reply.tree)) ||
					(reply.inventory !== undefined &&
						!inventory(reply.inventory, reply.windows)) ||
					(reply.status === "listed" &&
						(!reply.inventory ||
							Object.keys(reply).some(
								(k) => !["status", "windows", "inventory"].includes(k),
							))) ||
					(reply.interaction !== undefined &&
						!interaction(reply.interaction)) ||
					(mode !== "apps" &&
						(reply.status === "observed" || reply.controls !== undefined) &&
						!validBindings(reply.controls, reply.tree, reply.interaction)) ||
					(reply.id !== undefined && !/^[A-F0-9-]{36}$/i.test(reply.id)) ||
					(reply.text !== undefined &&
						(typeof reply.text !== "string" ||
							Buffer.byteLength(reply.text) > 16384)) ||
					(reply.count !== undefined && !Number.isSafeInteger(reply.count))
				)
					return this.close();
				buffer = "";
				clearTimeout(pending.alarm);
				this.waiting = undefined;
				pending.ok(reply);
			} catch {
				this.close();
			}
		});
	}
	async send(request: Request): Promise<Reply> {
		if (this.closed || this.waiting) throw new Error("not_ready");
		return new Promise((ok, fail) => {
			this.waiting = {
				ok,
				fail,
				alarm: setTimeout(() => this.close(), this.timeout),
			};
			this.child.stdin.write(JSON.stringify(request) + "\n");
		});
	}
	close() {
		if (this.closed) return;
		this.closed = true;
		if (this.waiting) {
			this.child.kill("SIGTERM");
			clearTimeout(this.waiting.alarm);
			this.waiting.fail(new Error("connection_lost"));
			this.waiting = undefined;
		}
		// Let a normal EOF tear down the private listener and the bundled fixture.
		// Cancel outstanding work immediately. Bound hangs even if launchd stalls.
		this.child.stdin.end();
		if (this.child.exitCode === null && this.child.signalCode === null) {
			const reaper = setTimeout(() => this.child.kill("SIGKILL"), 900).unref();
			this.child.once("exit", () => clearTimeout(reaper));
		}
	}
}
