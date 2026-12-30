// 只取官方 daemon 的构建输入。临时 Git 目录不会成为 Hooty 的工作区、子模块或运行时依赖。
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	artifacts,
	binary,
	build,
	local,
	manifest,
	targets,
	tree,
	verifyVersion,
} from "./daemons.mjs";

const base = "145f6b3a1f9239e82e587ad60a17290227ae1b55";
const sockets = "4595411f84cdc2246bc374bd0a3d40ca0eba7203";
const reconnect = "ed3cf65fb402dc48990b019e97b828b0b3e85ea9";
const system = process.argv[2] ?? local;
if (!Object.hasOwn(targets, system))
	throw Error(`未知 pi-env 构建目标：${system}`);
// 两个 Windows 任务必须原生执行连接测试，不能因 runner 或 Node 架构不符跳过。
if (
	process.env.GITHUB_ACTIONS === "true" &&
	system.startsWith("windows-") &&
	system !== local
)
	throw Error(`需要 ${system} 原生运行连接测试，当前为 ${local}`);
const target = targets[system];

function sources(cwd) {
	const git = (...args) =>
		execFileSync("git", args, {
			cwd,
			timeout: 180_000,
			encoding: "utf8",
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		}).trim();
	git("init", "-q");
	git("config", "core.autocrlf", "false");
	git("remote", "add", "origin", "https://github.com/earendil-works/pi.git");
	git("config", "remote.origin.promisor", "true");
	git("config", "remote.origin.partialclonefilter", "blob:none");
	git(
		"fetch",
		"--quiet",
		"--depth=1",
		"--filter=blob:none",
		"--no-tags",
		"origin",
		base,
		sockets,
		reconnect,
	);
	const take = (ref, ...files) =>
		git(
			"restore",
			`--source=${ref}`,
			"--staged",
			"--",
			...files.map((p) => `packages/env/${p}`),
		);
	take(base, "daemon", "package.json", "docs/platform-paths.json");
	take(sockets, "daemon/src/net.rs");
	take(reconnect, "daemon/src/agent/relay.rs", "daemon/src/agent/ws.rs");
	if (git("write-tree", "--missing-ok") !== tree)
		throw Error("pi-env 构建源码与锁定的 Git 树不符");
	// 一次性获取这棵树的文件，避免按文件逐个访问 GitHub。
	const blobs = git("ls-files", "--stage")
		.split("\n")
		.map((row) => row.split(" ")[1]);
	git("fetch", "--quiet", "--no-tags", "origin", ...blobs);
	git("checkout-index", "--all");
	return join(cwd, "packages/env/daemon");
}

const work = mkdtempSync(join(tmpdir(), "hooty-pi-env-"));
try {
	const cwd = sources(work);
	const env = { ...process.env, PI_ENV_BUILD: build };
	if (system.startsWith("windows-"))
		env.RUSTFLAGS = "-C target-feature=+crt-static";
	const run = (command, ...args) =>
		execFileSync(command, args, {
			cwd,
			env,
			timeout: 900_000,
			stdio: "inherit",
		});
	run("rustup", "target", "add", target);
	const flags = [
		"--release",
		"--locked",
		"--target",
		target,
		"--target-dir",
		join(work, "target"),
	];
	run("cargo", "build", ...flags);
	const file = join(work, "target", target, "release", binary(system));
	if (system === local) {
		verifyVersion(file);
		// 包含上游四线程共 200 次连接关闭及 59/60 秒、429、409、抖动边界。
		run(
			"cargo",
			"test",
			...flags,
			"--",
			"net::tests::a_duplicate_of_a_new_connection_shuts_it_down",
			"agent::relay::tests",
			"agent::ws::tests",
			"agent::tests::compares_versions_as_dotted_numbers",
			"http::tests::cancel_aborts_before_and_after_the_head",
			"http::tests::the_timeout_bounds_the_whole_head",
		);
	}
	const bytes = readFileSync(file);
	const folder = join(artifacts, `pi-env-${system}`);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, binary(system)), bytes, { mode: 0o755 });
	const receipt = JSON.stringify(manifest(system, bytes), null, 2);
	writeFileSync(join(folder, "build.json"), `${receipt}\n`);
	console.log(receipt);
} finally {
	rmSync(work, { recursive: true, force: true });
}
