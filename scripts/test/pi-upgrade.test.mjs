// 升级只受当前仓库的 Pi 约束。插件同步另看目标实例的实际版本及启动来源。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkSync, installedVersion, sourcePis } from "../pi-upgrade.mjs";

test("核对真正加载的底层依赖，独立版本的包按声明校验", (t) => {
	const root = mkdtempSync(join(tmpdir(), "hooty-pi-versions-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const write = (dir, values) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "package.json"), JSON.stringify(values));
	};
	const source = join(root, "apps/roam");
	const dependencies = {
		"@earendil-works/pi-env": "1.12.0",
		"@earendil-works/pi-images": "0.1.1",
	};
	write(source, { version: "1.12.0", dependencies });
	for (const [name, version] of Object.entries(dependencies))
		write(join(root, "node_modules", name), { version });
	assert.equal(installedVersion(source), "1.12.0");
	write(join(source, "node_modules/@earendil-works/pi-env"), {
		version: "1.11.0",
	});
	assert.throws(() => installedVersion(source), /pi-env.*1\.11\.0.*1\.12\.0/);
});

const roam = "/Users/test/Hooty Project/apps/roam";
const node =
	"/Applications/Pi Roam.app/Contents/Resources/runtime/node/bin/node";
const flags = "--conditions=source --disable-warning=ExperimentalWarning";
const dir = "/Users/test/Library/Application Support/Pi/pis/other";
const child = `${flags} ${roam}/src/bin.ts server --port 51563`;
const supervisor = `${node} ${flags} ${roam}/src/supervisor.ts ${dir} ${dir} ${child}`;

test("识别目录含空格的实例，排除另一份源码、发行包和会话进程", () => {
	const table = [
		` 12 10 ${node} ${child}`,
		` 10 1 ${supervisor}`,
		` 14 12 ${node} ${flags} ${roam}/src/worker.ts`,
		` 20 1 ${node} ${child.replace("Project", "Other")}`,
		` 21 1 ${node} /Applications/runtime/dist/pi-roam.js server`,
		` 22 1 /bin/bash -c grep ${roam}/src/bin.ts server`,
	].join("\n");
	assert.deepEqual(sourcePis(table, roam), [{ pid: 12, directory: dir }]);
});

test("按名称启动的 Mac 实例用数据目录查询状态", () => {
	const logs = "/Users/test/Library/Logs/Pi/pis/other";
	const named = `${node} ${flags} ${roam}/src/supervisor.ts ${dir} ${logs} ${child}`;
	assert.deepEqual(sourcePis(`10 1 ${named}`, roam), [
		{ pid: 10, directory: dir },
	]);
});

test("重启间隙的 supervisor 和独立前台服务都阻止替换依赖", () => {
	const table = `10 1 ${supervisor}\n11 1 node ${child}`;
	assert.deepEqual(
		sourcePis(table, roam)
			.map((pi) => pi.pid)
			.sort(),
		[10, 11],
	);
});

test("只允许对当前源码、版本相同而且没有在执行更新的目标同步", () => {
	const version = "1.12.0";
	const pi = { pid: 12, version, applying: null };
	const valid = (server) => checkSync("apply", server, version, [pi]);
	valid(pi);
	assert.throws(
		() => valid({ ...pi, version: "1.11.0" }),
		/1\.11\.0.*1\.12\.0/,
	);
	assert.throws(() => valid({ ...pi, pid: 13 }), /PID 13/);
	assert.throws(
		() => valid({ ...pi, applying: { on: "plugins", since: 1 } }),
		/正在更新/,
	);
	assert.throws(() => valid(undefined), /未启动/);
	checkSync("start", undefined, version, []);
});
