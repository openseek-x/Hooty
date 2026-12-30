// 只操作临时目录。原生程序的执行测试由两端打包流程在真实运行目录中完成。
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	DAEMON_SYSTEMS,
	daemonPath,
} from "../../apps/roam/scripts/install-pieces.ts";
import {
	binary,
	installDaemons,
	local,
	manifest,
	release,
	targets,
	version,
} from "../pi-env/daemons.mjs";

function fixture(
	t,
	system = local === "linux-x64" ? "linux-arm64" : "linux-x64",
) {
	const dir = mkdtempSync(join(tmpdir(), "hooty-daemons-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const from = join(dir, "artifacts");
	const pkg = (version) =>
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ name: "@earendil-works/pi-env", version }),
		);
	pkg(release);
	const folder = join(from, `pi-env-${system}`);
	const file = join(dir, "bin", daemonPath(system));
	mkdirSync(join(dir, "bin", `pi-env-${system}`), { recursive: true });
	writeFileSync(file, "original");
	mkdirSync(folder, { recursive: true });
	const prepare = (text, changes = {}) => {
		const bytes = Buffer.from(text);
		writeFileSync(join(folder, binary(system)), bytes);
		writeFileSync(
			join(folder, "build.json"),
			JSON.stringify({ ...manifest(system, bytes), ...changes }),
		);
	};
	return {
		pkg,
		prepare,
		file,
		apply: (mode = "development") => installDaemons(dir, mode, from),
	};
}

it("打包覆盖和 Pi Roam 相同的八个目标，缺件时保留原件", (t) => {
	assert.deepEqual(Object.keys(targets).sort(), [...DAEMON_SYSTEMS].sort());
	for (const system of DAEMON_SYSTEMS)
		assert.equal(daemonPath(system), `pi-env-${system}/${binary(system)}`);
	const { prepare, file, apply } = fixture(t);
	prepare(version);
	assert.throws(() => apply("desktop"), /缺少.*构建/);
	assert.equal(readFileSync(file, "utf8"), "original");
});

it("拒绝旧构建、错架构清单、错源码、哈希损坏和升级后的 npm 包", (t) => {
	const { pkg, prepare, file, apply } = fixture(t);
	prepare(release);
	assert.throws(() => apply(), /构建校验失败/);
	for (const change of [
		{ system: local },
		{ tree: "different" },
		{ sha256: "different" },
		{ version: release },
	]) {
		prepare(version, change);
		assert.throws(() => apply(), /构建校验失败/);
	}
	prepare(version);
	pkg("1.12.1");
	assert.throws(() => apply(), /重新核对/);
	assert.equal(readFileSync(file, "utf8"), "original");
});

it("开发环境可只准备一个目标，重复安装不重写同一文件", (t) => {
	const { prepare, file, apply } = fixture(t);
	prepare(version);
	apply();
	assert.equal(readFileSync(file, "utf8"), version);
	utimesSync(file, 1, 1);
	apply();
	assert.equal(statSync(file).mtimeMs, 1000);
});

it("Windows 清单与哈希都配套时，仍拒绝把另一架构的程序打进安装包", (t) => {
	for (const system of ["windows-x64", "windows-arm64"]) {
		const other = system === "windows-x64" ? "windows-arm64" : "windows-x64";
		const { prepare, apply, file } = fixture(t, system);
		prepare(
			readFileSync(
				join(
					import.meta.dirname,
					"../../node_modules/@earendil-works/pi-env/bin",
					daemonPath(other),
				),
			),
		);
		assert.throws(() => apply(), /Windows 程序格式或架构不符/);
		assert.equal(readFileSync(file, "utf8"), "original");
	}
});
