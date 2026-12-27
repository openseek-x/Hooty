// 在覆盖依赖或插件副本之前检查在用的 Pi，包含不由 npm run dev 启动的源码实例。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const roam = join(root, "apps/roam");

// npm 优先使用工作区内的安装，再找根目录提升的依赖。各包按各自的声明校验。
export function installedVersion(source) {
	const manifest = (file) => JSON.parse(readFileSync(file, "utf8"));
	const { version, dependencies } = manifest(join(source, "package.json"));
	for (const [name, expected] of Object.entries(dependencies)) {
		if (
			!name.startsWith("@earendil-works/pi-") &&
			name !== "@earendil-works/chord"
		)
			continue;
		const file = join("node_modules", name, "package.json");
		const local = join(source, file);
		const actual = manifest(
			existsSync(local) ? local : join(source, "../..", file),
		).version;
		if (actual !== expected)
			throw new Error(
				`${name} 已安装 ${actual}，要求 ${expected}，请先运行 npm run setup`,
			);
	}
	return version;
}

// supervisor 的命令行还含有子进程的启动命令。按父子关系合并，重启间隙也算在用。
export function sourcePis(table, source) {
	const supervisors = new Map();
	const servers = [];
	const prefix = ` ${source}/src/`;
	for (const line of table.split("\n")) {
		const row = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
		if (!row) continue;
		const [, pid, parent, command] = row;
		const entry = command.indexOf(prefix);
		if (entry < 0 || !/(?:^|\/)node(?: --\S+)*$/.test(command.slice(0, entry)))
			continue;
		const args = command.slice(entry + prefix.length);
		if (args.startsWith("supervisor.ts ")) {
			// --dir 的 data 和 state 相同。Mac 按名称启动时，第二个参数是单独的日志目录。
			const directory =
				args.match(/^supervisor\.ts (\/.+) \1 --conditions=source /)?.[1] ??
				args.match(
					/^supervisor\.ts (\/.+\/Library\/Application Support\/Pi\/pis\/[a-z0-9_-]+) \//,
				)?.[1];
			supervisors.set(Number(pid), { pid: Number(pid), directory });
		} else if (/^bin\.ts server(?: |$)/.test(args)) {
			servers.push({ pid: Number(pid), parent: Number(parent) });
		}
	}
	const result = [];
	for (const { pid, parent } of servers) {
		result.push({ pid, directory: supervisors.get(parent)?.directory });
		supervisors.delete(parent);
	}
	return [...result, ...supervisors.values()];
}

function running() {
	const table = execFileSync(
		"ps",
		["-ww", "-U", String(process.getuid()), "-o", "pid=,ppid=,command="],
		{
			encoding: "utf8",
			timeout: 5000,
			maxBuffer: 16 * 1024 * 1024,
		},
	);
	return sourcePis(table, roam);
}

// 首次安装还没有 node_modules，只有发现运行中的实例或即将同步插件时才加载 Pi。
async function status(directory) {
	const { existingDataDir } = await import("../apps/roam/src/files.ts");
	const { askServer, askSupervisor, ASK_MS } = await import(
		"../apps/roam/src/local-socket.ts"
	);
	const data = await existingDataDir(directory);
	if (!data) return;
	const request = { kind: "status" };
	const server = await askServer(data, request, ASK_MS);
	if (server.kind === "answered" && server.answer.kind === "running")
		return server.answer;
	if (
		server.kind === "none" &&
		(await askSupervisor(data, request, ASK_MS)).kind === "none"
	)
		return;
	throw new Error(`无法确认 ${directory} 是否空闲，请先检查该 Pi 的状态`);
}

export function checkSync(action, server, version, instances) {
	if (!server) {
		if (action === "apply")
			throw new Error("开发实例未启动，请先运行 npm run dev");
		return;
	}
	if (!instances.some((pi) => pi.pid === server.pid))
		throw new Error(
			`目标 Pi (PID ${server.pid}) 并非由当前源码启动，已取消同步`,
		);
	if (server.version !== version)
		throw new Error(
			`运行中的 Pi 为 ${server.version}，源码为 ${version}，请先停止实例再启动`,
		);
	if (server.applying) throw new Error("该 Pi 正在更新插件，请等本次更新完成");
}

async function preflight(action, directory) {
	if (action === "installed") return installedVersion(roam);
	if (action === "start" || action === "apply") {
		const version = installedVersion(roam);
		const server = await status(directory);
		checkSync(action, server, version, server ? running() : []);
		return;
	}
	if (action !== "upgrade")
		throw new Error("需要 upgrade、installed、start 或 apply");
	const instances = running();
	if (!instances.length) return;
	for (const { pid, directory } of instances) {
		const server = directory && (await status(directory));
		const label = directory ? relative(root, directory) : "源码进程";
		const details =
			server?.pid === pid
				? `Pi ${server.version}，${server.workers.length} 个会话进程`
				: "待核实";
		console.error(`${label} (PID ${pid})，${details}`);
	}
	throw new Error(
		"仍有 Pi 使用此仓库。请确认任务结束，逐个停止并备份，再升级或重装依赖。",
	);
}

if (import.meta.main) {
	try {
		await preflight(process.argv[2], process.argv[3]);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
