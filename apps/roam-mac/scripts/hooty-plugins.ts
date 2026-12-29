// This is the allowlist for the desktop app, not a scan of the developer's plugins or local runtime.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	copyFile,
	cp,
	lstat,
	mkdir,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";

// The Computer Use source directory also contains a Swift package, pilot apps and local build products.
// Only inspect these two directories, never descend into other trees or follow links.
async function bundleComputer(src: string, dest: string) {
	for (const dir of ["", "host"]) {
		const from = join(src, dir);
		if (!(await lstat(from)).isDirectory())
			throw Error(`Expected a Computer Use directory: ${from}`);
		const to = join(dest, dir);
		await mkdir(to); // Do not merge with a previously populated directory.
		// Exact file names only: in particular never ship the pilot-only
		// sealed registry or newly added local experiments by extension.
		const files = dir
			? [
					"access.ts",
					"apps.ts",
					"bridge.ts",
					"catalog.ts",
					"desk.ts",
					"desktop.ts",
					"frame.ts",
					"identity.ts",
					"interrupt.ts",
					"live.ts",
					"native.ts",
					"runtime.ts",
					"surface.ts",
					"surface-pipe.ts",
				]
			: [
					"plugin.json",
					"plugin.ts",
					"contract.ts",
					"verbs.ts",
					"server.ts",
					"worker.ts",
					"web.tsx",
				];
		for (const file of files) {
			const source = join(from, file);
			const stat = await lstat(source);
			if (!stat.isFile() || stat.nlink !== 1)
				throw Error(`Unexpected Computer Use input: ${source}`);
			await copyFile(source, join(to, file));
		}
	}
}

export async function bundleHootyPlugins(
	repository: string,
	installedRoam: string,
	version: string,
) {
	await bundleWebPlugins(repository, installedRoam, version);
	const plugins = join(installedRoam, "plugins");
	const computer = join(plugins, "hooty-computer");
	await bundleComputer(join(repository, "plugins/hooty-computer"), computer);
	await checkManifest(computer, "hooty.computer");
}

async function checkManifest(dest: string, id: string) {
	const manifest = JSON.parse(
		await readFile(join(dest, "plugin.json"), "utf8"),
	);
	if (manifest.name !== id) throw Error(`Expected ${id} in the desktop build`);
}

// Windows 没有 Mac 的运行包快照。对已核验的 ZIP 解压结果建立同格式清单，随插件固定下来。
export async function bundleWindowsPlugins(
	repository: string,
	installedRoam: string,
	version: string,
	chromium: string,
) {
	const lines: string[] = [];
	for (const file of await readdir(chromium, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (file.isDirectory()) continue;
		if (!file.isFile()) throw Error(`Unexpected Chromium entry: ${file.name}`);
		const path = join(file.parentPath, file.name);
		const name = relative(chromium, path).split(sep).join("/");
		const hash = createHash("sha256");
		const stream = createReadStream(path);
		for await (const chunk of stream) hash.update(chunk);
		lines.push(`${hash.digest("hex")} ${stream.bytesRead} chromium/${name}`);
	}
	if (
		!lines.some((line) => line.endsWith(" chromium/chrome-headless-shell.exe"))
	)
		throw Error("Missing Windows Chromium");
	await bundleWebPlugins(
		repository,
		installedRoam,
		version,
		lines.sort().join("\n"),
	);
}

// 两端共用界面和浏览器插件。只有 Mac 携带原生电脑控制组件。
async function bundleWebPlugins(
	repository: string,
	installedRoam: string,
	version: string,
	windowsManifest?: string,
) {
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(version))
		throw new Error("Invalid Chromium version");
	for (const [name, id] of [
		["hooty-ui", "hooty.ui"],
		["hooty-browser", "hooty.browser"],
	] as const) {
		const src = join(repository, "plugins", name);
		const dest = join(installedRoam, "plugins", name);
		await cp(src, dest, {
			recursive: true,
			force: false,
			errorOnExist: true,
			filter: async (path) => {
				const first = relative(src, path).split(sep)[0];
				if (
					[
						"test",
						"package.json",
						"tsconfig.json",
						"node_modules",
						".DS_Store",
					].includes(first)
				)
					return false;
				const entry = await lstat(path);
				if (!entry.isDirectory() && !entry.isFile())
					throw Error(`Unexpected entry in ${name}: ${path}`);
				return true;
			},
		});
		await checkManifest(dest, id);
		if (name === "hooty-browser") {
			for (const file of [
				"server.ts",
				"web.tsx",
				"worker.ts",
				"host/embedded.ts",
			])
				if (!(await lstat(join(dest, file))).isFile())
					throw Error(`Missing ${file}`);
		}
	}
	await writeFile(
		join(installedRoam, "plugins/hooty-browser/host/embedded.ts"),
		`// 版本和文件清单由打包脚本固定。\nexport const embeddedVersion: string | undefined = ${JSON.stringify(version)};\nexport const windowsManifest: string | undefined = ${JSON.stringify(windowsManifest)};\n`,
	);
}
