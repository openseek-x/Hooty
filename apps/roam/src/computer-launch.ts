// One descriptor, not a credential: only the Mac app can start the signed witness on the other end. Never resolve a
// path, an arbitrary fd or a new connection from the environment. Only the two spawns below reproduce the hint.

import { type ChildProcess, type StdioOptions, spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import { getCompileCacheDir } from "node:module";
import { Socket } from "node:net";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { Plugin, PluginScript, PluginsOptions } from "@earendil-works/chord/plugins";

const FD = 4;
const SLOT = Symbol.for("com.hooty.app.computer.witness");

/** Take the fixed socket without reading even one byte intended for the server. */
function inherited(): Socket | undefined {
	const hint = process.env.HOOTY_COMPUTER_FD;
	delete process.env.HOOTY_COMPUTER_FD;
	if (process.platform !== "darwin" || hint !== "4") return undefined;
	// In particular never take over Node's own IPC channel, even with a forged hint.
	if (process.channel !== undefined && (process.channel as { fd?: number }).fd !== 3) return undefined;
	try {
		if (!fstatSync(FD).isSocket()) return undefined;
		const options = { fd: FD, pauseOnCreate: true };
		const socket = new Socket(options).unref();
		// isSocket alone admits TCP. Node 26 adopts a Unix socket as a Pipe (also used for FIFOs, excluded above).
		// This is a private Node detail: a different or missing handle type means no computer, not a fallback.
		const handle = (socket as { _handle?: { constructor?: { name?: string } } })._handle;
		if (handle?.constructor?.name === "Pipe" && socket.isPaused()) return socket;
		socket.destroy();
	} catch {
		// No such descriptor or not a stream Node can adopt. A normal start must still work.
	}
	return undefined;
}

// The shipped root in the verified, link-free runtime. Chord resolves the root, repository and directory separately:
// a repository linked into a root can live anywhere. No package may require external code at evaluation time.
function shipped(plugin: Plugin, root: string): boolean {
	const inside = (path: string) => path === root || resolve(path).startsWith(root + sep);
	return (
		plugin.root === root &&
		inside(plugin.repo) &&
		inside(plugin.dir) &&
		Object.values(plugin.facets).every(inside) &&
		(plugin.package?.external.length ?? 0) === 0
	);
}

type Select = NonNullable<PluginsOptions["select"]>;

/** Only the bundled CLI's explicit start, its detached supervisor, and that supervisor's first server. */
export class ComputerLaunch {
	#socket: Socket | undefined;
	readonly #next: string | undefined;
	readonly #plugins: string | undefined;
	#selected = false;
	#claimed = false;

	constructor(role: "command" | "supervisor", command: readonly string[]) {
		this.#socket = inherited();
		if (this.#socket === undefined) return;
		// The Mac launcher must have disabled the Node cache *before* pi-roam.js called enableCompileCache().
		// Keep it disabled in the server too: a later enableCompileCache() can otherwise open the user's cache again.
		const [, program, ...args] = process.argv;
		const pinned = process.env.PI_ROAM_PI_DIRS !== undefined;
		if (
			process.env.NODE_DISABLE_COMPILE_CACHE === "1" &&
			getCompileCacheDir() === undefined &&
			process.env.NODE_COMPILE_CACHE === undefined &&
			process.env.NODE_OPTIONS === undefined &&
			process.env.NODE_PATH === undefined &&
			process.env.ESBUILD_BINARY_PATH === undefined &&
			process.execArgv.length === 0 &&
			program !== undefined &&
			process.env.PI_ROAM_HAND_OVER === undefined
		) {
			if (role === "supervisor") {
				if (
					pinned &&
					!process.channel &&
					basename(program) === "supervisor.js" &&
					command.length === 2 &&
					command[0] === join(dirname(program), "pi-roam.js") &&
					command[1] === "server"
				) {
					this.#next = command[0];
					delete process.env.NODE_DISABLE_COMPILE_CACHE; // spawn sets it again for the first server only
					return;
				}
			} else if (command.length === 1 && command[0] === program && basename(program) === "pi-roam.js") {
				if (pinned && process.connected && args.length === 1 && args[0] === "server") {
					this.#plugins = join(dirname(program), "..", "plugins");
					return;
				}
				const start = args.length === 1 || (args.length === 3 && args[0] === "--pi");
				if (!pinned && !process.channel && start && args.at(-1) === "start") {
					this.#next = join(dirname(program), "supervisor.js");
					return;
				}
			}
		}
		// In particular, restart --replacing goes through a hand-over helper. Never send it a socket.
		this.close();
	}

	/** The CLI starts a detached supervisor; the supervisor starts a server with its log and IPC on fd 3. */
	spawn(args: readonly string[], env: NodeJS.ProcessEnv, log?: number): ChildProcess {
		const stdio: StdioOptions = log === undefined ? ["ignore", "ignore", "ignore"] : ["ignore", log, log, "ipc"];
		if (
			this.#socket !== undefined &&
			!this.#socket.destroyed &&
			this.#next !== undefined &&
			args[0] === this.#next &&
			env.PI_ROAM_PI_DIRS !== undefined &&
			args.at(-1) === "server" &&
			(log === undefined ? args.length === 5 && args[3] === process.argv[1] : args.length === 2)
		) {
			stdio[3] ??= "ignore";
			stdio[FD] = FD;
			env = { ...env, NODE_DISABLE_COMPILE_CACHE: "1", HOOTY_COMPUTER_FD: "4" };
		}
		try {
			return spawn(process.execPath, args, { detached: log === undefined, env, stdio, windowsHide: true });
		} finally {
			this.close(); // also on failure; a retry or restart must not forward a reused fd number
		}
	}

	get server(): ComputerLaunch | undefined {
		return this.#plugins !== undefined && this.#socket !== undefined ? this : undefined;
	}

	/** No Chord CodeCache (V8 bytes) or FacetCache (scripts). Keep the actual selection, including its identity.
	 * Every discovery passes here, including the first page or worker after startup, before any plugin builds. */
	uncached(select: Select): { select: Select } {
		return {
			select: async (found, context) => {
				const choices = await select(found, context);
				if (this.#socket === undefined) return choices;
				const root = this.#plugins;
				// Chord loads an unmentioned plugin as its root says. An excluded one never runs.
				if (
					root === undefined ||
					found.plugins.some((p) => choices.get(p.name)?.kind !== "exclude" && !shipped(p, root))
				)
					this.close();
				else this.#selected = true;
				return choices;
			},
		};
	}

	/** One synchronous claim, only while loading the initial server set. Check the actual scripts as well. */
	offer(scripts: readonly PluginScript[]): void {
		if (this.#socket === undefined || this.#claimed) return;
		const root = this.#plugins;
		if (
			!this.#selected ||
			root === undefined ||
			SLOT in process ||
			!Object.isExtensible(process) ||
			!scripts.some(
				({ plugin, built }) =>
					plugin.facets.server === join(root, "hooty-computer", "server.ts") && built.kind === "script",
			) ||
			scripts.some(
				({ plugin, built }) =>
					!shipped(plugin, root) ||
					(built.kind === "script" &&
						(built.links.length !== 0 ||
							built.inputs.some(({ file }) => !resolve(file).startsWith(dirname(root) + sep)))),
			)
		)
			this.close();
		else Object.defineProperty(process, SLOT, { configurable: true, value: this.#take });
	}

	readonly #take = (): Socket | undefined => {
		if (this.#claimed) return undefined;
		this.#claimed = true;
		this.#withdraw();
		return this.#socket;
	};

	#withdraw(): void {
		if (Object.getOwnPropertyDescriptor(process, SLOT)?.value === this.#take) Reflect.deleteProperty(process, SLOT);
	}

	/** No late claim after startup. Retain the ability to revoke even a claimed socket. */
	listening(): void {
		if (!this.#claimed) this.close();
	}

	close(): void {
		if (this.#socket === undefined) return;
		this.#withdraw();
		this.#socket.destroy();
		this.#socket = undefined;
	}
}
