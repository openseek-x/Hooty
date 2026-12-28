// 哪些命令要先问一句：会删东西、动系统、发到网上这类，做了不好收回的。读文件、改文件、跑脚本不问。
// 先识别明确的 cat 写文件，再做保守的文本判断。它挡的是 AI 手滑，不是沙箱：
// 命令去跑一个事先写好的脚本，脚本里做了什么这里看不到。

/** 为什么要问，对应 `messages.ts` 里的一句话。`any` 是选了“每条都问”。 */
export const RISKS = [
	"delete",
	"disk",
	"admin",
	"system",
	"stop",
	"git",
	"send",
	"install",
	"script",
	"data",
	"app",
	"self",
	"review",
	"any",
] as const;
export type Risk = (typeof RISKS)[number];

type Rule = Risk | ((args: readonly string[]) => Risk | undefined);

const when =
	(risk: Risk, test: (args: readonly string[]) => boolean): Rule =>
	(args) =>
		test(args) ? risk : undefined;
const has =
	(...words: readonly string[]) =>
	(args: readonly string[]) =>
		args.some((arg) => words.includes(arg));
/** 第一个不是选项的词：`git -C x push` 里的子命令要另外处理带值的选项。 */
const verb = (args: readonly string[]) => args.find((arg) => !arg.startsWith("-"));

/** 每个程序什么时候要问。 */
const RULES: Readonly<Record<string, Rule>> = {
	// 没写要删什么的（`xargs rm`）也问。
	rm: when("delete", (args) => {
		const paths = args.filter((arg) => !arg.startsWith("-"));
		return paths.length === 0 || !paths.every(temporary);
	}),
	rmdir: "delete",
	unlink: "delete",
	shred: "delete",
	srm: "delete",
	truncate: "delete",
	rimraf: "delete",
	trash: "delete",
	rsync: (args) =>
		args.some((arg) => arg.startsWith("--delete") || arg === "--remove-source-files")
			? "delete"
			: args.some((arg) => /^[^/\s]+:/.test(arg))
				? "send"
				: undefined,
	dd: "disk",
	fdisk: "disk",
	diskutil: when("disk", (args) => !["list", "info", "activity"].includes(verb(args) ?? "list")),
	sudo: "admin",
	doas: "admin",
	su: "admin",
	shutdown: "system",
	reboot: "system",
	halt: "system",
	launchctl: when("system", (args) => !["list", "print"].includes(verb(args) ?? "list")),
	systemctl: when("system", (args) => !["status", "list-units", "show", "is-active"].includes(verb(args) ?? "status")),
	defaults: when("system", has("write", "delete", "import", "rename")),
	networksetup: when("system", (args) => args.some((arg) => /^-(?:set|add|remove|create)/.test(arg))),
	scutil: when("system", has("--set")),
	pmset: when("system", (args) => !args.includes("-g")),
	crontab: when("system", (args) => !args.includes("-l")),
	chmod: when("system", recursive),
	chown: when("system", recursive),
	csrutil: "system",
	spctl: "system",
	tccutil: "system",
	dscl: "system",
	passwd: "system",
	security: "system",
	kill: when("stop", (args) => !args.includes("-0") && !args.every((arg) => /^(?:-\w+|%\d+|\$!)$/.test(arg))),
	killall: "stop",
	pkill: "stop",
	git: gitRisk,
	gh: ghRisk,
	npm: packageRisk,
	pnpm: packageRisk,
	yarn: packageRisk,
	bun: packageRisk,
	cargo: when("send", has("publish")),
	twine: when("send", has("upload")),
	docker: (args) =>
		has("push")(args) ? "send" : has("rm", "rmi", "prune", "down", "kill", "stop")(args) ? "stop" : undefined,
	scp: "send",
	sftp: "send",
	ftp: "send",
	mail: "send",
	sendmail: "send",
	curl: curlRisk,
	wget: when("send", (args) => args.some((arg) => /^--(?:post|method|body)/.test(arg) && !/=GET$/i.test(arg))),
	brew: when("install", has("install", "uninstall", "remove", "upgrade", "reinstall", "tap", "cleanup", "autoremove")),
	port: when("install", has("install", "uninstall", "upgrade")),
	apt: when("install", has("install", "remove", "purge", "upgrade", "autoremove")),
	"apt-get": when("install", has("install", "remove", "purge", "upgrade", "autoremove")),
	installer: "install",
	softwareupdate: when("install", has("-i", "--install")),
	dropdb: "data",
	terraform: when("send", has("apply", "destroy")),
	kubectl: when("send", has("delete", "apply", "scale", "drain", "replace", "patch")),
	osascript: "app",
	hooty: when("self", (args) => {
		// 裸命令会启动服务。实例名可以叫 status，不能把它当成只读子命令。
		const at = args[0] === "--instance" || args[0] === "--pi" ? 2 : /^--(?:instance|pi)=/.test(args[0] ?? "") ? 1 : 0;
		return !["--help", "--version", "status", "list", "paths", "config"].includes(args[at] ?? "start");
	}),
	"pi-roam": when("self", (args) => !["status", "list", "paths", "config"].includes(verb(args) ?? "status")),
	find: (args) => {
		if (args.includes("-delete")) return "delete";
		const at = args.findIndex((arg) => /^-(?:exec|execdir|ok|okdir)$/.test(arg));
		return at < 0 ? undefined : riskOf(args.slice(at + 1));
	},
};

/** 整段文字里一眼能看出来的：下载了直接跑、脚本里删文件、删数据库内容。 */
const ANYWHERE: readonly (readonly [Risk, RegExp])[] = [
	["script", /\b(?:curl|wget)\b[^\n;]*\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|python3?|node|perl|ruby)\b/],
	["script", /\b(?:ba|z)?sh\b[^\n;|]*(?:<\(|\$\(|`)\s*(?:curl|wget)\b/],
	[
		"delete",
		/\bshutil\.rmtree\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\.unlink\(|\b(?:rm|unlink|rmdir)(?:Sync)?\(/,
	],
	["data", /\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b/i],
	["disk", />\s*\/dev\/(?:r?disk|sd|nvme)/],
];

/** 这些词后面跟着的才是真正要跑的命令。 */
const WRAPPERS = new Set(
	"env nohup time command builtin exec eval nice stdbuf caffeinate xargs timeout gtimeout then do else elif if while until ! bash sh zsh dash ksh".split(
		" ",
	),
);

/** 命令 `command` 要不要先问，为什么；`undefined` 是不用问。 */
export function commandRisk(command: string): Risk | undefined {
	const input = quotedFileInput(command);
	if (!input) return textRisk(command);
	const outside = textRisk(`${input.header}\n${input.tail}`);
	if (outside || !input.tail.trim()) return outside;
	// 写完又执行其他步骤时，仍提示核对敏感代码，不能断定正文里的操作已被调用。
	return textRisk(input.body.join("\n")) ? "review" : undefined;
}

/** 用同一条规则定位正文中的风险，行号按用户看到的整条命令计算。 */
export function reviewLine(command: string) {
	const input = quotedFileInput(command);
	if (!input) return undefined;
	const index = input.body.findIndex((line) => textRisk(line) !== undefined);
	return index < 0 ? undefined : { line: index + 2, text: input.body[index]! };
}

/** 只识别第一条命令里有引号、完整闭合、静态路径的 cat 输入。未加引号的正文可能执行命令替换。 */
function quotedFileInput(command: string) {
	if (!command.includes("<<")) return undefined;
	const lines = command.split("\n");
	const header = lines[0] ?? "";
	const match =
		/^[ \t]*cat[ \t]+>>?[ \t]*[\w./-]+[ \t]+<<[ \t]*(['"])(\w+)\1[ \t]*$/.exec(header) ??
		/^[ \t]*cat[ \t]+<<[ \t]*(['"])(\w+)\1[ \t]+>>?[ \t]*[\w./-]+[ \t]*$/.exec(header);
	if (!match) return undefined;
	const end = lines.indexOf(match[2]!, 1);
	if (end < 0) return undefined;
	return { header, body: lines.slice(1, end), tail: lines.slice(end + 1).join("\n") };
}

function textRisk(command: string): Risk | undefined {
	const text = command.replace(/\\\r?\n/g, "");
	for (const [risk, pattern] of ANYWHERE) if (pattern.test(text)) return risk;
	// 输出去哪里（`2>/dev/null`、`2>&1`）不是命令的参数，先去掉。
	const plain = text.replace(/&>>?|\d*>&\d+/g, " ").replace(/\d*>>?\s*[^\s;&|()<>]+/g, " ");
	for (const part of plain.split(/&&|\|\||\$\(|[;&|\n(){}`]/)) {
		const risk = riskOf(part.split(/\s+/).map((word) => word.replace(/["'\\]/g, "")));
		if (risk !== undefined) return risk;
	}
	return undefined;
}

function riskOf(words: readonly string[]): Risk | undefined {
	let rest = words.filter((word) => word !== "");
	// 去掉前面的赋值、包装命令和它们的选项，剩下的第一个词就是要跑的程序。
	for (;;) {
		const [first] = rest;
		if (first === undefined) return undefined;
		if (/^[A-Za-z_]\w*=/.test(first)) rest = rest.slice(1);
		else if (WRAPPERS.has(nameOf(first))) {
			rest = rest.slice(1);
			while (rest[0] !== undefined && /^(?:-.*|\d+[smh]?)$/.test(rest[0])) rest = rest.slice(1);
		} else break;
	}
	const name = nameOf(rest[0]!);
	if (/^(?:mkfs|newfs)/.test(name)) return "disk";
	const rule = Object.hasOwn(RULES, name) ? RULES[name] : undefined;
	return typeof rule === "function" ? rule(rest.slice(1)) : rule;
}

/** 程序名：不管写没写路径。 */
function nameOf(word: string): string {
	return word.slice(word.lastIndexOf("/") + 1);
}

/** 系统的临时目录里某个写明了名字的东西：删它不用问。 */
function temporary(path: string): boolean {
	return /^(?:\/private)?\/(?:tmp|var\/folders\/\w+\/\w+\/T)\/[\w.-]*\w/.test(path) && !/\.\.|\$/.test(path);
}

function recursive(args: readonly string[]): boolean {
	return args.some((arg) => arg === "--recursive" || /^-[a-zA-Z]*R/.test(arg));
}

function gitRisk(args: readonly string[]): Risk | undefined {
	// `-C 目录`、`-c 设置` 带一个值，跳过去才是子命令。
	let at = 0;
	while (args[at]?.startsWith("-")) at += args[at] === "-C" || args[at] === "-c" ? 2 : 1;
	const [name, ...rest] = args.slice(at);
	switch (name) {
		case "push":
			return "send";
		case "clean":
			return rest.some((arg) => arg === "--dry-run" || /^-\w*n/.test(arg)) ? undefined : "delete";
		case "reset":
			return rest.includes("--hard") ? "git" : undefined;
		case "checkout":
			return rest.some((arg) => arg === "--" || arg === "." || arg === "-f" || arg === "--force")
				? "git"
				: undefined;
		case "restore":
			return rest.includes("--staged") && !rest.includes("--worktree") ? undefined : "git";
		case "branch":
			return rest.some((arg) => arg === "-D" || arg === "-d" || arg === "--delete") ? "git" : undefined;
		case "stash":
			return rest[0] === "drop" || rest[0] === "clear" ? "git" : undefined;
		case "filter-branch":
		case "filter-repo":
			return "git";
		default:
			return undefined;
	}
}

function ghRisk(args: readonly string[]): Risk | undefined {
	const [topic, action] = args.filter((arg) => !arg.startsWith("-"));
	if (topic === "api")
		return args.some((arg) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)/.test(arg)) ? "send" : undefined;
	if (topic === "auth") return action === "status" ? undefined : "system";
	const reads = ["list", "view", "status", "diff", "checks", "checkout", "clone", "download", "watch", "search"];
	return action === undefined || topic === "search" || reads.includes(action) ? undefined : "send";
}

function packageRisk(args: readonly string[]): Risk | undefined {
	if (["publish", "unpublish", "deprecate"].includes(verb(args) ?? "")) return "send";
	return args.some((arg) => arg === "-g" || arg === "--global") || args[0] === "global" ? "install" : undefined;
}

function curlRisk(args: readonly string[]): Risk | undefined {
	// 发给本机的不算发出去。
	const addresses = args.filter((arg) => /^https?:\/\//.test(arg));
	if (
		addresses.length > 0 &&
		addresses.every((arg) => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/.test(arg))
	)
		return undefined;
	const method = args.findIndex((arg) => arg === "-X" || arg === "--request");
	if (method >= 0 && !/^(?:GET|HEAD)$/i.test(args[method + 1] ?? "GET")) return "send";
	return args.some((arg) => /^(?:-X(?!GET|HEAD)\w+|-[a-zA-Z]*[dFT]$|--data|--form|--upload-file|--json)/.test(arg))
		? "send"
		: undefined;
}
