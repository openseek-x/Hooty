// Windows 运行包使用真实插件目录和版本锁，错误的离线程序不能解压或覆盖已有输出。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleWindowsPlugins } from "../../apps/roam-mac/scripts/hooty-plugins.ts";

const root = resolve(import.meta.dirname, "../..");

it("Windows 仅携带界面和浏览器，不带 Mac 电脑控制、测试或本机依赖", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "hooty-win-plugins-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const engine = join(folder, "chromium");
	await mkdir(engine);
	await assert.rejects(
		bundleWindowsPlugins(root, folder, "1.2.3.4", engine),
		/Missing Windows Chromium/,
	);
	await writeFile(join(engine, "chrome-headless-shell.exe"), "test", {
		mode: 0o755,
	});
	await bundleWindowsPlugins(root, folder, "1.2.3.4", engine);
	const plugins = join(folder, "plugins");
	assert.deepEqual((await readdir(plugins)).sort(), [
		"hooty-browser",
		"hooty-ui",
	]);
	for (const name of await readdir(plugins)) {
		const files = await readdir(join(plugins, name));
		for (const expected of ["server.ts", "web.tsx", "plugin.json"])
			assert.ok(files.includes(expected), expected);
		for (const omitted of [
			"test",
			"tsconfig.json",
			"package.json",
			"node_modules",
		])
			assert.ok(!files.includes(omitted), omitted);
	}
});

it("Windows 浏览器绑定同目录 Node 与随包版本，拒绝丢失、替换或多出的引擎文件", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "hooty-win-engine-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const engine = join(folder, "chromium");
	const binary = join(engine, "chrome-headless-shell.exe");
	const locale = join(engine, "locales", "zh-CN.pak");
	await mkdir(join(engine, "locales"), { recursive: true });
	await writeFile(binary, "test", { mode: 0o755 });
	await writeFile(locale, "lang");
	await bundleWindowsPlugins(root, folder, "1.2.3.4", engine);
	const host = join(folder, "plugins", "hooty-browser", "host");
	const { embeddedVersion } = await import(
		pathToFileURL(join(host, "embedded.ts")).href
	);
	const { embeddedPath, verifyEmbedded } = await import(
		pathToFileURL(join(host, "bundled.ts")).href
	);
	assert.equal(embeddedVersion, "1.2.3.4");
	const node = join(folder, "node.exe");
	assert.equal(embeddedPath(node), binary);
	assert.equal(embeddedPath(join(folder, "other.exe")), undefined);
	await verifyEmbedded(binary);
	await writeFile(locale, "evil");
	await assert.rejects(verifyEmbedded(binary), /corrupt/);
	await rm(locale);
	await assert.rejects(verifyEmbedded(binary), /incomplete/);
	await writeFile(locale, "lang");
	await writeFile(join(engine, "extra.dll"), "extra");
	await assert.rejects(verifyEmbedded(binary), /unexpected/);
	await rm(binary);
	assert.equal(embeddedPath(node), undefined);
});

it("拒绝损坏的 Windows Node 压缩包，不改动已有目录", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "hooty-win-archive-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const out = join(folder, "runtime");
	const pins = await readFile(
		join(root, "apps/roam-mac/scripts/pins/pins.env"),
		"utf8",
	);
	const version = /^NODE_VERSION=(\S+)/m.exec(pins)[1];
	const file = `node-${version}-win-x64.zip`;
	await writeFile(join(folder, file), "invalid");
	const run = () =>
		execFileSync(
			process.execPath,
			[
				join(root, "apps/roam-windows/Package/runtime.ts"),
				"--arch",
				"x64",
				"--archives",
				folder,
				"--out",
				out,
			],
			{ stdio: "pipe", timeout: 15_000 },
		);
	assert.throws(run, /Archive mismatch: node-/);
	assert.deepEqual(await readdir(folder), [file]);
	await mkdir(out);
	await writeFile(join(out, "keep"), "untouched");
	assert.throws(run, /Output already exists/);
	assert.equal(await readFile(join(out, "keep"), "utf8"), "untouched");
});
