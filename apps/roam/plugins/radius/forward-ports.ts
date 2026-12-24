// Hooty：这台电脑上哪些端口可以有网址，和端口后面现在是哪个程序。
// 分享的是主人确认时看到的那个网站。端口空出来以后可能换成完全无关的程序，所以分享时记下是谁在听，
// 以后每次有访客来都对一下；认不出来的系统上，端口断过就不再算同一个。

import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";

/** 后面通常是数据库、远程登录和管理接口，不是给人看的网页。云端也有同样一张表，这里先挡住。 */
const SENSITIVE: ReadonlySet<number> = new Set([
	1433, 1521, 2049, 2375, 2376, 2377, 2379, 2380, 3306, 3389, 5432, 5433, 5900, 5901, 5985, 5986, 6379, 6380, 6443,
	8500, 9042, 9200, 9222, 9229, 9300, 10250, 11211, 11434, 26379, 27017, 27018,
]);

/** 端口 `port` 能不能有网址：小于 1024 的只有网页用的 80 和 443。 */
export function forwardable(port: number): boolean {
	return port === 80 || port === 443 || (port >= 1024 && port <= 65535 && !SENSITIVE.has(port));
}

/**
 * 端口后面是谁：没有程序；认得出（`who`：程序名和它所在的文件夹，重启后不变；`pids`：现在的进程）；
 * 有程序但认不出来（别的用户的，或者这个系统上没法认）。
 */
export type PortProgram =
	| { readonly kind: "none" }
	| { readonly kind: "known"; readonly who: readonly string[]; readonly pids: readonly number[] }
	| { readonly kind: "unknown" };

/** 连一下本机的端口最多等多久。 */
const PROBE_MS = 1_000;

/** `localhost` 的端口 `port` 上有没有程序在听。 */
export function listening(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect({ host: "localhost", port, timeout: PROBE_MS });
		const done = (answer: boolean) => {
			socket.destroy();
			resolve(answer);
		};
		socket.on("connect", () => done(true));
		// 连得慢不等于没有。
		socket.on("timeout", () => done(true));
		socket.on("error", () => done(false));
	});
}

/** 端口 `port` 后面现在是谁（见 `PortProgram`）。 */
export async function programOn(port: number): Promise<PortProgram> {
	const found = await listenersOf(port).catch(() => undefined);
	if (found !== undefined && found.length > 0) return known(found);
	return (await listening(port)) ? { kind: "unknown" } : { kind: "none" };
}

/** 一个在听的进程：编号、程序名、所在的文件夹。 */
type Listener = { readonly pid: number; readonly command: string; readonly folder: string };

function known(listeners: readonly Listener[]): PortProgram {
	return {
		kind: "known",
		who: [...new Set(listeners.map(({ command, folder }) => `${command}\t${folder}`))].sort(),
		pids: listeners.map(({ pid }) => pid),
	};
}

function listenersOf(port: number): Promise<readonly Listener[]> {
	switch (process.platform) {
		case "darwin":
			return listenersByLsof(port);
		case "linux":
			return listenersByProc(port);
		default:
			return Promise.resolve([]);
	}
}

const LSOF = "/usr/sbin/lsof";

/** `lsof` 的输出，每行一个字段；什么都没找到时它也算失败，当成空的。 */
function lsof(args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(LSOF, args, { timeout: 5_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
			if (error !== null && typeof error.code !== "number") reject(error);
			else resolve(stdout);
		});
	});
}

async function listenersByLsof(port: number): Promise<readonly Listener[]> {
	const commands = new Map<number, string>();
	let pid = 0;
	let command = "";
	for (const line of (await lsof(["+c", "0", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"])).split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith("c")) command = line.slice(1);
		else if (line.startsWith("n") && /^(?:\*|127\.\d+\.\d+\.\d+|\[::1?\]):\d+$/.test(line.slice(1)))
			commands.set(pid, command);
	}
	if (commands.size === 0) return [];
	const found: Listener[] = [];
	for (const line of (await lsof(["-a", "-nP", "-p", [...commands.keys()].join(","), "-d", "cwd", "-Fpn"])).split(
		"\n",
	)) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith("n") && commands.has(pid))
			found.push({ pid, command: commands.get(pid)!, folder: line.slice(1) });
	}
	// 刚好在两次之间退出了：这次认不全，当成认不出来。
	return found.length === commands.size ? found : [];
}

/** `/proc/net/tcp` 里算本机能连到的地址：任意地址，和回环地址。 */
const LOCAL = /^(?:0{8}|[0-9A-F]{6}7F|0{32}|0{24}01000000|0{16}FFFF0000(?:0{8}|[0-9A-F]{6}7F)):/;

/** Linux 上从 `/proc`（`root`）里找：先找到在听的套接字，再找它是哪个进程的。 */
export async function listenersByProc(port: number, root = "/proc"): Promise<readonly Listener[]> {
	const inodes = new Set<string>();
	const suffix = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
	for (const file of ["net/tcp", "net/tcp6"]) {
		const lines = (await readFile(join(root, file), "utf8").catch(() => "")).split("\n");
		for (const line of lines) {
			const fields = line.trim().split(/\s+/);
			const [, address = "", , state] = fields;
			if (state === "0A" && address.endsWith(suffix) && LOCAL.test(address)) inodes.add(`socket:[${fields[9]}]`);
		}
	}
	if (inodes.size === 0) return [];
	const owned = new Set<string>();
	const found: Listener[] = [];
	for (const name of await readdir(root)) {
		if (!/^\d+$/.test(name)) continue;
		const process = join(root, name);
		// 别的用户的进程看不到，跳过。
		const files = await readdir(join(process, "fd")).catch(() => []);
		const links = await Promise.all(files.map((file) => readlink(join(process, "fd", file)).catch(() => "")));
		const held = links.filter((link) => inodes.has(link));
		if (held.length === 0) continue;
		for (const link of held) owned.add(link);
		const command = (await readlink(join(process, "exe"))).replace(/ \(deleted\)$/, "");
		found.push({ pid: Number(name), command, folder: await readlink(join(process, "cwd")) });
	}
	return owned.size === inodes.size ? found : [];
}

/** 进程 `pid` 还在不在。 */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** 认过一次以后，进程都还在的话，多久之内不用再认。 */
const TRUSTED_MS = 3_000;

/** 端口后面还是不是原来那个程序：同时来的访客一起等一次，刚认过的不再认。 */
export class PortPrograms {
	readonly #look: (port: number) => Promise<PortProgram>;
	readonly #seen = new Map<number, { readonly at: number; readonly program: PortProgram }>();
	readonly #looking = new Map<number, Promise<PortProgram>>();

	constructor(look: (port: number) => Promise<PortProgram> = programOn) {
		this.#look = look;
	}

	/** 现在是谁，总是重新认。 */
	now(port: number): Promise<PortProgram> {
		let looking = this.#looking.get(port);
		if (looking === undefined) {
			looking = this.#look(port)
				.then((program) => {
					this.#seen.set(port, { at: performance.now(), program });
					return program;
				})
				.finally(() => this.#looking.delete(port));
			this.#looking.set(port, looking);
		}
		return looking;
	}

	/** 现在是谁，刚认过、进程也都还在时用刚才的。 */
	recent(port: number): Promise<PortProgram> {
		const seen = this.#seen.get(port);
		if (seen?.program.kind === "known" && performance.now() - seen.at < TRUSTED_MS && seen.program.pids.every(alive))
			return Promise.resolve(seen.program);
		return this.now(port);
	}
}
