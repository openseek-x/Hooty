// 哪些命令要先问一句：按规则给出放行、询问或拒绝。读文件、改文件、跑普通构建命令放行；
// 会删东西、动系统、发到网上、跑看不见的代码这类先问；清空根目录、写裸盘这类直接拒绝。
// 先识别明确的 cat 写文件，再做逐条简单命令的规则判断。它挡的是 AI 手滑，不是沙箱：
// 命令去跑一个事先写好的脚本，脚本里做了什么这里看不到，所以解释器和内联代码先问。

/** 为什么要问，对应 `messages.ts` 里的一句话。`any` 是规则没放行或选了“每条都问”。 */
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

/** 一条命令的裁决。`deny` 不弹卡片，直接不跑。 */
export type Decision =
	| { readonly verdict: "allow" }
	| { readonly verdict: "ask"; readonly risk: Risk }
	| { readonly verdict: "deny" };

/** 单个程序的规则结果；`undefined` 表示没覆盖，落到默认询问。 */
type Outcome = "allow" | "deny" | Risk | undefined;
type Rule = Risk | "allow" | "deny" | ((args: readonly string[]) => Outcome);

const ALLOW: Decision = { verdict: "allow" };
const ask = (risk: Risk): Decision => ({ verdict: "ask", risk });
const deny: Decision = { verdict: "deny" };

const when =
	(risk: Risk, test: (args: readonly string[]) => boolean): Rule =>
	(args) =>
		test(args) ? risk : "allow";
const has =
	(...words: readonly string[]) =>
	(args: readonly string[]) =>
		args.some((arg) => words.includes(arg));
/** 第一个不是选项的词：`git -C x push` 里的子命令要另外处理带值的选项。 */
const verb = (args: readonly string[]) => args.find((arg) => !arg.startsWith("-"));

/** 清空根目录、家目录或系统目录：不管谁点错都直接拒绝。 */
const CATASTROPHIC = new Set([
	"/",
	"/*",
	"~",
	"~/*",
	"$HOME",
	"$HOME/*",
	"/System",
	"/System/*",
	"/usr",
	"/usr/*",
	"/etc",
	"/etc/*",
	"/bin",
	"/bin/*",
	"/sbin",
	"/sbin/*",
	"/Library",
	"/Library/*",
	"/Applications",
	"/Applications/*",
	"/var",
	"/var/*",
	"/private",
	"/private/*",
	"/opt",
	"/opt/*",
	"/dev",
	"/dev/*",
]);

/** 每个程序什么时候要问、放行或拒绝。 */
const RULES: Record<string, Rule> = {
	// 没写要删什么的（`xargs rm`）也问。
	rm: (args) => {
		const paths = args.filter((arg) => !arg.startsWith("-"));
		if (paths.some((path) => CATASTROPHIC.has(path.replace(/\/+$/, "") || "/"))) return "deny";
		return paths.length === 0 || !paths.every(temporary) ? "delete" : "allow";
	},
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
				: "allow",
	dd: (args) => (args.some((arg) => /^of=\/dev\/(?:r?disk|sd|nvme)/.test(arg)) ? "deny" : "disk"),
	fdisk: "disk",
	diskutil: when("disk", (args) => !["list", "info", "activity"].includes(verb(args) ?? "list")),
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
	date: when("system", has("-s", "--set")),
	awk: when("script", (args) => args.some((arg) => /\bsystem\s*\(/.test(arg))),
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
		has("push")(args) ? "send" : has("rm", "rmi", "prune", "down", "kill", "stop")(args) ? "stop" : "allow",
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
	hooty: selfRisk,
	"pi-roam": selfRisk,
	find: findRisk,
	source: "script",
	".": "script",
};

/** 无条件放行的只读、查询和常见本地文件操作。写文件工具另有一道关，这里只挡会丢东西或发出去的命令。 */
const ALLOWED = [
	// 查看和文本处理
	"ls",
	"pwd",
	"cd",
	"echo",
	"printf",
	"cat",
	"tac",
	"head",
	"tail",
	"less",
	"more",
	"wc",
	"sort",
	"uniq",
	"cut",
	"tr",
	"column",
	"file",
	"stat",
	"du",
	"df",
	"which",
	"whereis",
	"type",
	"basename",
	"dirname",
	"realpath",
	"readlink",
	"uname",
	"whoami",
	"id",
	"hostname",
	"sw_vers",
	"diff",
	"cmp",
	"comm",
	"jq",
	"yq",
	"tree",
	"sed",
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"ag",
	"ack",
	"fd",
	"fzf",
	"strings",
	"xxd",
	"hexdump",
	"od",
	"nl",
	"rev",
	"paste",
	"join",
	"expand",
	"unexpand",
	"fold",
	"fmt",
	"seq",
	"yes",
	"md5",
	"md5sum",
	"shasum",
	"sha256sum",
	"base64",
	"man",
	// 本地文件操作
	"mkdir",
	"touch",
	"cp",
	"mv",
	"ln",
	"tee",
	"tar",
	"zip",
	"unzip",
	"gzip",
	"gunzip",
	"bzip2",
	"open",
	"pbcopy",
	"pbpaste",
	// shell 内建和控制词
	"true",
	"false",
	"test",
	"[",
	"sleep",
	"export",
	"unset",
	"set",
	"shift",
	"exit",
	"wait",
	"jobs",
	"fg",
	"bg",
	"read",
	"local",
	"return",
	":",
	"for",
	"case",
	"select",
	"fi",
	"done",
	"esac",
	// 构建和检查工具
	"make",
	"cmake",
	"ninja",
	"tsc",
	"eslint",
	"prettier",
	"biome",
	"jest",
	"vitest",
	"mocha",
	"pytest",
	"py.test",
	"ruff",
	"black",
	"mypy",
	"flake8",
	"pylint",
	"go",
	"gofmt",
	"goimports",
	"golangci-lint",
	"rustc",
	"rustfmt",
	"javac",
	"gradle",
	"mvn",
	"dotnet",
	"swiftc",
	"xcodebuild",
	"xcrun",
	"pod",
	"bundle",
	"rake",
	"composer",
	"mix",
	"zig",
	"gcc",
	"g++",
	"clang",
	"clang++",
	"cc",
	// 包管理器（全局安装和发布另有规则）
	"pip",
	"pip3",
	// 查看进程和网络状态
	"ps",
	"pgrep",
	"lsof",
	"netstat",
	"ss",
	"ping",
	"dig",
	"nslookup",
	"traceroute",
	"env",
	"printenv",
	"sysctl",
];
for (const name of ALLOWED) RULES[name] = "allow";

/** 运行看不见的代码：解释器和内联代码先问，只看版本和帮助时放行。 */
const RUNNERS = new Set([
	"python",
	"python2",
	"python3",
	"node",
	"nodejs",
	"deno",
	"tsx",
	"ts-node",
	"ruby",
	"perl",
	"php",
	"lua",
	"java",
]);
for (const name of RUNNERS) RULES[name] = runnerRisk;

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
	"env nohup time command builtin exec nice stdbuf caffeinate xargs timeout gtimeout then do else elif if while until !".split(
		" ",
	),
);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

/** 命令 `command` 要不要先问，为什么；`undefined` 是不用问。 */
export function commandDecision(command: string): Decision {
	const spliced = command.replace(/\\\r?\n/g, "");
	const input = quotedFileInput(spliced);
	if (!input) return textDecision(spliced);
	const outside = textDecision(`${input.header}\n${input.tail}`);
	if (outside.verdict === "deny") return outside;
	// 写完又执行其他步骤时，仍提示核对敏感代码，不能断定正文里的操作已被调用。
	const bodyRisk = input.body.some((line) => textRisk(line) !== undefined);
	if (!input.tail.trim() || !bodyRisk) return outside;
	if (outside.verdict === "allow" || (outside.verdict === "ask" && outside.risk === "script")) return ask("review");
	return outside;
}

/** 按模式裁决：直接拒绝的命令在任何模式下都不跑，`off` 只跳过询问。 */
export function commandVerdict(mode: "risky" | "off", command: string): Decision {
	if (command.trim() === "") return { verdict: "allow" };
	const decision = commandDecision(command);
	if (decision.verdict === "deny" || mode === "risky") return decision;
	return { verdict: "allow" };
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

/** 一段命令文字里所有简单命令里最严格的裁决。 */
function textDecision(command: string): Decision {
	const anywhere = textRisk(command);
	if (anywhere !== undefined) return ask(anywhere);
	const parsed = splitCommands(command);
	if (!parsed.ok) return ask("any");
	let decision = ALLOW;
	for (const words of parsed.commands) decision = strictest(decision, decideWords(words));
	for (const inner of parsed.substitutions) decision = strictest(decision, textDecision(inner));
	return decision;
}

/** 整段文字里一眼能看出来的风险。 */
function textRisk(command: string): Risk | undefined {
	const text = command.replace(/\\\r?\n/g, "");
	for (const [risk, pattern] of ANYWHERE) if (pattern.test(text)) return risk;
	return undefined;
}

/** 最严格的裁决优先：拒绝 > 询问 > 放行；都要问时具体原因比 `any` 优先。 */
function strictest(a: Decision, b: Decision): Decision {
	const rank = (decision: Decision) => (decision.verdict === "deny" ? 2 : decision.verdict === "ask" ? 1 : 0);
	if (rank(b) !== rank(a)) return rank(b) > rank(a) ? b : a;
	if (a.verdict !== "ask" || b.verdict !== "ask") return a;
	return a.risk === "any" && b.risk !== "any" ? b : a;
}

type Parsed = { commands: string[][]; substitutions: string[]; ok: boolean };

/** 按 shell 的分隔符拆简单命令；引号里的内容不拆，命令替换和反引号单独收集。 */
function splitCommands(command: string): Parsed {
	const commands: string[][] = [];
	const substitutions: string[] = [];
	let words: string[] = [];
	let word = "";
	let hasWord = false;
	let quote: "'" | '"' | null = null;
	let ok = true;
	const flushWord = () => {
		if (!hasWord) return;
		words.push(word);
		word = "";
		hasWord = false;
	};
	const flushCommand = () => {
		flushWord();
		if (words.length > 0) commands.push(words);
		words = [];
	};
	const append = (text: string) => {
		word += text;
		hasWord = true;
	};
	for (let at = 0; at < command.length && ok; at++) {
		const char = command[at]!;
		if (quote === "'") {
			if (char === "'") quote = null;
			else append(char);
			continue;
		}
		if (quote === '"') {
			if (char === '"') {
				quote = null;
				continue;
			}
			if (char === "\\") {
				if (at + 1 >= command.length) break;
				const next = command[++at]!;
				append(next === '"' || next === "\\" || next === "$" || next === "`" ? next : `\\${next}`);
				continue;
			}
			if (char === "$" && command[at + 1] === "(") {
				const read = readDollarParen(command, at);
				if (!read) {
					ok = false;
					break;
				}
				substitutions.push(read.inner);
				at = read.end;
				append("$sub");
				continue;
			}
			if (char === "`") {
				const read = readBacktick(command, at);
				if (!read) {
					ok = false;
					break;
				}
				substitutions.push(read.inner);
				at = read.end;
				append("$sub");
				continue;
			}
			append(char);
			continue;
		}
		if (char === "\\") {
			if (at + 1 >= command.length) break;
			const next = command[++at]!;
			if (next !== "\n") append(next);
			continue;
		}
		if (char === "'") {
			quote = "'";
			hasWord = true;
			continue;
		}
		if (char === '"') {
			quote = '"';
			hasWord = true;
			continue;
		}
		if (char === "#" && !hasWord) {
			while (at + 1 < command.length && command[at + 1] !== "\n") at++;
			continue;
		}
		if (char === " " || char === "\t" || char === "\r") {
			flushWord();
			continue;
		}
		if (char === "\n" || char === ";") {
			flushCommand();
			continue;
		}
		if (char === "&") {
			if (command[at + 1] === ">" || command[at + 1] === ">>") {
				if (hasWord && /^\d+$/.test(word)) {
					word = "";
					hasWord = false;
				} else flushWord();
				at++;
				at = skipRedirection(command, at + 1);
				continue;
			}
			if (command[at + 1] === "&") at++;
			flushCommand();
			continue;
		}
		if (char === "|") {
			if (command[at + 1] === "|" || command[at + 1] === "&") at++;
			flushCommand();
			continue;
		}
		if (char === "(" || char === ")") {
			flushCommand();
			continue;
		}
		if (char === ">" || char === "<") {
			// 进程替换会跑括号里的命令，单独收集。
			if ((char === "<" || char === ">") && command[at + 1] === "(") {
				const read = readBalanced(command, at + 2);
				if (!read) {
					ok = false;
					break;
				}
				substitutions.push(read.inner);
				at = read.end;
				append("$sub");
				continue;
			}
			if (hasWord && /^\d+$/.test(word)) {
				word = "";
				hasWord = false;
			} else flushWord();
			at = skipRedirection(command, at);
			continue;
		}
		if (char === "$" && command[at + 1] === "(") {
			const read = readDollarParen(command, at);
			if (!read) {
				ok = false;
				break;
			}
			substitutions.push(read.inner);
			at = read.end;
			append("$sub");
			continue;
		}
		if (char === "`") {
			const read = readBacktick(command, at);
			if (!read) {
				ok = false;
				break;
			}
			substitutions.push(read.inner);
			at = read.end;
			append("$sub");
			continue;
		}
		append(char);
	}
	if (quote !== null) ok = false;
	flushCommand();
	return { commands, substitutions, ok };
}

/** 跳过重定向符号和它后面的目标词，目标不作为命令参数。 */
function skipRedirection(command: string, from: number): number {
	let at = from;
	while (at < command.length && /[<>|&]/.test(command[at]!)) at++;
	while (at < command.length && /[ \t]/.test(command[at]!)) at++;
	let quote: "'" | '"' | null = null;
	while (at < command.length) {
		const char = command[at]!;
		if (quote === "'") {
			if (char === "'") quote = null;
			at++;
			continue;
		}
		if (quote === '"') {
			if (char === '"') quote = null;
			at++;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			at++;
			continue;
		}
		if (char === "\\") {
			at += 2;
			continue;
		}
		if (/[ \t\r\n;|&)]/.test(char)) break;
		at++;
	}
	return at - 1;
}

/** `$(` 或 `$((`：前者收集内部命令，后者只是算术。 */
function readDollarParen(command: string, at: number): { inner: string; end: number } | undefined {
	if (command[at + 2] === "(") {
		const close = command.indexOf("))", at + 3);
		if (close >= 0) return { inner: "", end: close + 1 };
	}
	return readBalanced(command, at + 2);
}

/** 从开括号后开始找配对的右括号，尊重引号与反斜杠。 */
function readBalanced(command: string, start: number): { inner: string; end: number } | undefined {
	let depth = 1;
	let quote: "'" | '"' | null = null;
	for (let at = start; at < command.length; at++) {
		const char = command[at]!;
		if (quote === "'") {
			if (char === "'") quote = null;
			continue;
		}
		if (quote === '"') {
			if (char === '"') quote = null;
			else if (char === "\\") at++;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}
		if (char === "\\") {
			at++;
			continue;
		}
		if (char === "(") depth++;
		else if (char === ")") {
			depth--;
			if (depth === 0) return { inner: command.slice(start, at), end: at };
		}
	}
	return undefined;
}

function readBacktick(command: string, at: number): { inner: string; end: number } | undefined {
	for (let end = at + 1; end < command.length; end++) {
		if (command[end] === "\\") {
			end++;
			continue;
		}
		if (command[end] === "`") return { inner: command.slice(at + 1, end), end };
	}
	return undefined;
}

/** 一条简单命令的裁决。 */
function decideWords(input: readonly string[]): Decision {
	let rest = [...input];
	for (;;) {
		const [first] = rest;
		if (first === undefined) return ALLOW;
		if (/^[A-Za-z_]\w*=/.test(first)) {
			rest = rest.slice(1);
			continue;
		}
		const name = nameOf(first);
		if (SHELLS.has(name)) return shellRisk(rest.slice(1));
		if (name === "eval") return textDecision(rest.slice(1).join(" "));
		if (name === "sudo" || name === "doas") {
			let args = rest.slice(1);
			while (args[0]?.startsWith("-")) {
				const option = args[0];
				args = args.slice(/^-[ugChp]$/.test(option) ? 2 : 1);
			}
			const inner = decideWords(args);
			if (inner.verdict === "deny") return inner;
			return ask("admin");
		}
		if (name === "xargs") {
			let args = rest.slice(1);
			while (args[0]?.startsWith("-")) {
				const option = args[0];
				args = args.slice(/^-[nIPds]$/.test(option ?? "") ? 2 : 1);
			}
			if (args.length === 0) return ALLOW;
			rest = args;
			continue;
		}
		if (WRAPPERS.has(name)) {
			rest = rest.slice(1);
			while (rest[0] !== undefined && /^(?:-.*|\d+[smh]?)$/.test(rest[0])) rest = rest.slice(1);
			if (name === "env") {
				while (rest[0] !== undefined && /^[A-Za-z_]\w*=/.test(rest[0])) rest = rest.slice(1);
			}
			continue;
		}
		break;
	}
	const [first] = rest;
	if (first === undefined) return ALLOW;
	const name = nameOf(first);
	if (/^(?:mkfs|newfs)/.test(name)) return deny;
	const rule = Object.hasOwn(RULES, name) ? RULES[name] : undefined;
	const outcome = typeof rule === "function" ? rule(rest.slice(1)) : rule;
	return outcomeOf(outcome);
}

function outcomeOf(outcome: Outcome): Decision {
	if (outcome === undefined) return ask("any");
	if (outcome === "allow") return ALLOW;
	if (outcome === "deny") return deny;
	return ask(outcome);
}

/** `bash -c "…"` 看里面的命令；其他跑脚本文件或交互读取的情况都问。 */
function shellRisk(args: readonly string[]): Decision {
	if (args.length > 0 && args.every((arg) => /^(?:--?[A-Za-z]*[hvV]|--version|--help)$/.test(arg))) return ALLOW;
	const at = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg) || arg === "--command");
	if (at >= 0) {
		const code = args[at + 1];
		return code === undefined ? ask("script") : textDecision(code);
	}
	return ask("script");
}

/** 解释器直接跑脚本或内联代码都问；只看版本、帮助时放行。 */
function runnerRisk(args: readonly string[]): Outcome {
	if (args.length > 0 && args.every((arg) => /^(?:--?[A-Za-z]*[hvV]|--version|--help)$/.test(arg))) return "allow";
	return "script";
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

function gitRisk(args: readonly string[]): Outcome {
	// `-C 目录`、`-c 设置` 带一个值，跳过去才是子命令。
	let at = 0;
	while (args[at]?.startsWith("-")) at += args[at] === "-C" || args[at] === "-c" ? 2 : 1;
	const [name, ...rest] = args.slice(at);
	switch (name) {
		case "push":
			return "send";
		case "clean":
			return rest.some((arg) => arg === "--dry-run" || /^-\w*n/.test(arg)) ? "allow" : "delete";
		case "reset":
			return rest.includes("--hard") ? "git" : "allow";
		case "checkout":
			return rest.some((arg) => arg === "--" || arg === "." || arg === "-f" || arg === "--force") ? "git" : "allow";
		case "restore":
			return rest.includes("--staged") && !rest.includes("--worktree") ? "allow" : "git";
		case "branch":
			return rest.some((arg) => arg === "-D" || arg === "-d" || arg === "--delete") ? "git" : "allow";
		case "stash":
			return rest[0] === "drop" || rest[0] === "clear" ? "git" : "allow";
		case "filter-branch":
		case "filter-repo":
			return "git";
		default:
			return "allow";
	}
}

function ghRisk(args: readonly string[]): Outcome {
	const [topic, action] = args.filter((arg) => !arg.startsWith("-"));
	if (topic === "api")
		return args.some((arg) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)/.test(arg)) ? "send" : "allow";
	if (topic === "auth") return action === "status" ? "allow" : "system";
	const reads = ["list", "view", "status", "diff", "checks", "checkout", "clone", "download", "watch", "search"];
	return action === undefined || topic === "search" || reads.includes(action) ? "allow" : "send";
}

function packageRisk(args: readonly string[]): Outcome {
	if (["publish", "unpublish", "deprecate"].includes(verb(args) ?? "")) return "send";
	return args.some((arg) => arg === "-g" || arg === "--global") || args[0] === "global" ? "install" : "allow";
}

function curlRisk(args: readonly string[]): Outcome {
	// 发给本机的不算发出去。
	const addresses = args.filter((arg) => /^https?:\/\//.test(arg));
	if (
		addresses.length > 0 &&
		addresses.every((arg) => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/.test(arg))
	)
		return "allow";
	const method = args.findIndex((arg) => arg === "-X" || arg === "--request");
	if (method >= 0 && !/^(?:GET|HEAD)$/i.test(args[method + 1] ?? "GET")) return "send";
	return args.some((arg) => /^(?:-X(?!GET|HEAD)\w+|-[a-zA-Z]*[dFT]$|--data|--form|--upload-file|--json)/.test(arg))
		? "send"
		: "allow";
}

/** `find` 只看删除和 `-exec` 里的命令，其他都是查找。 */
function findRisk(args: readonly string[]): Outcome {
	let decision: Decision = ALLOW;
	if (args.includes("-delete")) decision = ask("delete");
	for (let at = 0; at < args.length; at++) {
		if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[at] ?? "")) continue;
		const end = args.findIndex((arg, index) => index > at && (arg === ";" || arg === "+"));
		const inner = args.slice(at + 1, end < 0 ? undefined : end);
		if (inner.length > 0) decision = strictest(decision, decideWords(inner));
		at = end < 0 ? args.length : end;
	}
	return decision.verdict === "allow" ? "allow" : decision.verdict === "deny" ? "deny" : decision.risk;
}

/** hooty 和 pi-roam 自己带值的选项：`--opt 值` 里的值不是子命令。 */
const SELF_VALUES = new Set([
	"instance",
	"pi",
	"dir",
	"profile",
	"port",
	"host",
	"public-host",
	"wait",
	"replacing",
	"from",
	"device",
	"name",
	"title",
	"description",
	"release",
	"session",
	"room",
	"bot",
	"mention",
	"request-id",
]);

/** 顶层只读命令。`status` 这类名字也可能只是别的选项的值，按位置词判断。 */
const SELF_READS = new Set(["status", "list", "paths", "config", "help"]);

/** 只读的第二级子命令，例如 `hooty room list`。 */
const SELF_READS_BELOW: Readonly<Record<string, ReadonlySet<string>>> = {
	bot: new Set(["list"]),
	room: new Set(["list"]),
	task: new Set(["list", "status"]),
	plugin: new Set(["list", "sources", "check"]),
};

/** 裸 hooty 会启动服务；子命令后的 `--help`、`--version` 只打印帮助，不用问。 */
function selfRisk(args: readonly string[]): Outcome {
	const words: string[] = [];
	let printsOnly = false;
	let literal = false;
	for (let at = 0; at < args.length; at++) {
		const arg = args[at]!;
		if (literal) words.push(arg);
		else if (arg === "--") literal = true;
		else if (arg === "-h") printsOnly = true;
		else if (!arg.startsWith("-")) words.push(arg);
		else if (arg.startsWith("--")) {
			const [name, value] = splitOption(arg.slice(2));
			if (name === "help" || name === "version") printsOnly = true;
			else if (value === undefined && SELF_VALUES.has(name)) at++;
		}
	}
	if (printsOnly) return "allow";
	const [command = "start", second] = words;
	if (SELF_READS.has(command)) return "allow";
	const reads = Object.hasOwn(SELF_READS_BELOW, command) ? SELF_READS_BELOW[command] : undefined;
	if (reads?.has(second ?? "")) return "allow";
	return "self";
}

function splitOption(option: string): readonly [string, string | undefined] {
	const at = option.indexOf("=");
	return at < 0 ? [option, undefined] : [option.slice(0, at), option.slice(at + 1)];
}
