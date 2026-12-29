import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { JsonValue } from "@earendil-works/chord/json";
import { dirsOf, existingDataDir, isPiName } from "./files.ts";
import { askServer } from "./local-socket.ts";

const help = [
	"hooty [--instance NAME] [--profile NAME] [--json]",
	"  bot login --stdin   从标准输入读取本实例「登录另一台设备」的一次性链接",
	"  bot logout",
	"  bot list [--room ID]",
	"  bot create --stdin --request-id ID   输入个人 Bot JSON，至少填写 name",
	"  bot run (--new|--session ID|--room ID) [--bot ID] [--mention ID ...] --stdin --request-id ID",
	"  room list [--room ID]",
	"  room send --room ID [--mention ID ...] --stdin --request-id ID",
	"  task list [--session ID|--room ID]",
	"  task status ID",
	"  task stop ID --request-id ID",
	"群消息公开给该群。先用 room list 核对 ID。相同写入重放时保留原请求 ID。",
].join("\n");

const options = {
	instance: { type: "string" },
	profile: { type: "string" },
	json: { type: "boolean" },
	help: { type: "boolean", short: "h" },
	stdin: { type: "boolean" },
	new: { type: "boolean" },
	session: { type: "string" },
	room: { type: "string" },
	bot: { type: "string" },
	mention: { type: "string", multiple: true },
	"request-id": { type: "string" },
} as const;

export function isBotCommand(args: string[]) {
	const { positionals } = parseArgs({ args, options, allowPositionals: true, strict: false });
	return ["bot", "room", "task"].includes(positionals[0] ?? "");
}

class Failure extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}
function invalid(): never {
	throw new Failure("invalid_argument", "参数不正确，请用 hooty bot --help 查看用法。");
}
function parse(args: string[]) {
	try {
		return parseArgs({ args, options, tokens: true, allowPositionals: true });
	} catch {
		return invalid();
	}
}
async function input() {
	if (process.stdin.isTTY) throw new Failure("invalid_argument", "请通过管道或重定向输入正文。");
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of process.stdin) {
		size += chunk.length;
		if (size > 1024 * 1024) throw new Failure("invalid_argument", "输入超过 1 MiB。");
		chunks.push(chunk);
	}
	const body = Buffer.concat(chunks)
		.toString("utf8")
		.replace(/\r?\n$/, "");
	if (!body.trim()) invalid();
	return body;
}
async function ask(data: string, name: string, args: JsonValue) {
	const reply = await askServer(data, { kind: "command", name, args }, 60000);
	if (reply.kind !== "answered") throw new Failure("unavailable", "实例没有响应。写入请保留原请求 ID 重试。");
	if (reply.answer.kind !== "answer") throw new Failure("unavailable", "请确认该实例已加载登录和 Hooty UI 插件。");
	return reply.answer.value;
}
function unauthorized(): never {
	throw new Failure("unauthenticated", "请使用此实例的设备链接运行 hooty bot login --stdin。");
}

async function execute(args: string[]) {
	const { positionals, values, tokens } = parse(args);
	if (values.help) return { ok: true, help };
	const seen = new Set<string>();
	for (const t of tokens) {
		if (t.kind !== "option") continue;
		if (t.name !== "mention" && seen.has(t.name)) invalid();
		seen.add(t.name);
	}
	const [group, verb, task] = positionals;
	const op = `${group} ${verb}`;
	const profile = values.profile ?? "default";
	if (!isPiName(profile) || (values.instance !== undefined && !isPiName(values.instance))) invalid();
	if (
		![
			"bot login",
			"bot logout",
			"bot create",
			"bot run",
			"bot list",
			"room send",
			"room list",
			"task status",
			"task stop",
			"task list",
		].includes(op)
	)
		invalid();
	if (positionals.length !== (op === "task stop" || op === "task status" ? 3 : 2)) invalid();
	const body = ["bot run", "bot create", "room send", "bot login"].includes(op);
	const login = op === "bot login";
	const logout = op === "bot logout";
	const { profile: _, instance, json: _json, help: __, stdin, "request-id": requestId, ...target } = values;
	if (body !== !!stdin || ((body && !login) || op === "task stop") !== (requestId !== undefined)) invalid();
	if ((login || logout) && Object.keys(target).length) invalid();
	const dirs = dirsOf(instance === undefined ? {} : { pi: instance });
	const data = await existingDataDir(dirs.data);
	if (!data) throw new Failure("unavailable", "目标实例不存在。");
	const folder = join(data, "bot-profiles");
	const path = join(folder, `${profile}.token`);
	if (login) {
		const url = URL.parse((await input()).trim());
		if (
			!url ||
			!["https:", "http:"].includes(url.protocol) ||
			url.pathname !== "/_pi-roam/sign-in/link/" ||
			!url.hash
		)
			invalid();
		await mkdir(folder, { recursive: true, mode: 0o700 });
		const file = await open(path, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "EEXIST")
				throw new Failure("profile_exists", "该登录名已保存，请先登出或指定其他 --profile。");
			throw error;
		});
		let saved = false;
		try {
			const token = await ask(data, "hooty-device-login", url.hash.slice(1));
			if (typeof token !== "string" || !token) unauthorized();
			await file.writeFile(token);
			saved = true;
		} finally {
			await file.close();
			if (!saved) await unlink(path);
		}
		return { ok: true, profile };
	}
	const token = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") unauthorized();
		throw error;
	});
	const result = (await ask(data, "hooty-bot", {
		token,
		request: {
			op,
			...target,
			...(task !== undefined ? { task } : {}),
			...(requestId !== undefined ? { requestId } : {}),
			...(body ? { text: await input() } : {}),
		},
	})) as { ok: boolean; error?: { code: string } };
	if (logout && (result.ok || result.error?.code === "unauthenticated")) {
		await unlink(path);
		return { ok: true, profile };
	}
	return result;
}

export async function runBotCommand(args: string[]) {
	const result = await execute(args).catch((error: unknown) => {
		const failure = error instanceof Failure ? error : new Failure("cli_error", "无法访问本机实例或凭据。");
		return { ok: false, error: { code: failure.code, message: failure.message } };
	});
	if (!result.ok) process.exitCode = 1;
	const json = args.includes("--json");
	if (!json && "help" in result) console.log(result.help);
	else if (!json && !result.ok && "error" in result) console.error(JSON.stringify(result.error));
	else console.log(JSON.stringify(result, null, json ? undefined : 2));
}
