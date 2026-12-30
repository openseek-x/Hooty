// 在宿主内定位随安装包交付的 rg，避免从插件缓存、工作目录或调用者的 PATH 解析程序。
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { forbidden } from "./api/v1/index.ts";

const profile = `(version 1)
(deny default)
(allow process-exec file-read* (literal (param "RG")))
(allow process-fork)
(allow process-exec (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/libexec") (subpath (param "ROOT")))
(allow sysctl-read)
(allow file-read* (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/libexec") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero") (subpath (param "ROOT")))
(allow file-write* (literal "/dev/null") (subpath (param "ROOT")))
(allow file-read-metadata (literal "/") (literal "/dev") (literal "/usr") (literal "/System") (literal "/private") (literal "/var") (literal "/tmp"))
(import "dyld-support.sb")
(allow file-read* (literal "/private/var/select/sh"))`;

function isolated(root: string, rg: string, command?: string) {
	const shell = ["/bin/bash", "--noprofile", "--norc", ...(command === undefined ? ["-i"] : ["-c", command])];
	if (process.platform === "darwin")
		return ["/usr/bin/sandbox-exec", "-D", `ROOT=${root}`, "-D", `RG=${rg}`, "-p", profile, ...shell];
	return [
		"/usr/bin/bwrap",
		"--unshare-all",
		"--die-with-parent",
		"--new-session",
		"--ro-bind",
		"/usr",
		"/usr",
		"--ro-bind",
		"/bin",
		"/bin",
		"--ro-bind-try",
		"/lib",
		"/lib",
		"--ro-bind-try",
		"/lib64",
		"/lib64",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--tmpfs",
		"/tmp",
		"--ro-bind",
		rg,
		"/run/hooty/bin/rg",
		"--bind",
		root,
		root,
		"--chdir",
		root,
		"--",
		...shell,
	];
}

/** 项目终端与 Bot 的 Bash 共用相同的进程限制。仅传入已授权的本机项目根目录。 */
export function projectCommand(root: string, command?: string) {
	if (process.platform !== "darwin" && process.platform !== "linux")
		throw forbidden("hooty: project shell unavailable");
	const specifier = `@vscode/ripgrep-${process.platform}-${process.arch}/bin/rg`;
	const rg = realpathSync(fileURLToPath(import.meta.resolve(specifier)));
	const bin = process.platform === "linux" ? "/run/hooty/bin" : dirname(rg);
	if (bin.includes(":")) throw forbidden("hooty: invalid project search path");
	return {
		argv: isolated(root, rg, command),
		inheritEnv: false,
		env: { PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${bin}`, HOME: root, TMPDIR: root, LC_ALL: "C" },
	};
}
