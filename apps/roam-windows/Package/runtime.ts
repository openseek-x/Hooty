// 在独立目录组装 Windows 运行包。构建机可以是 Mac 或 Windows，安装之后不再下载程序。
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstatSync } from "node:fs";
import {
	copyFile,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	unlink,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	buildRelease,
	REPOSITORY,
	ROAM,
} from "../../roam/scripts/build-release.ts";
import { daemonPath, nodePins } from "../../roam/scripts/install-pieces.ts";
import { bundleWindowsPlugins } from "../../roam-mac/scripts/hooty-plugins.ts";

const chromeVersion = "159.0.8154.112";
const chromeHash =
	"7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd";
// Git Bash 附带的 GNU tar 无法直接解压 ZIP。Windows 使用系统自带的 bsdtar。
const tar =
	process.platform === "win32"
		? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
		: "tar";

function npm(cwd: string, args: string[]) {
	const cli = process.env.npm_execpath;
	if (!cli) throw Error("Use npm run windows:runtime");
	return execFileSync(process.execPath, [cli, ...args], {
		cwd,
		timeout: 600_000,
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
		stdio: ["ignore", "pipe", "inherit"],
	});
}

// 离线预取的压缩包与在线下载走同一校验。解压前必须匹配仓库中固定的摘要。
async function unpack(
	work: string,
	url: string,
	digest: string,
	archives?: string,
	members: string[] = [],
) {
	const name = basename(new URL(url).pathname);
	const file = join(work, name);
	if (archives) {
		await copyFile(join(archives, name), file);
	} else {
		const response = await fetch(url, {
			signal: AbortSignal.timeout(600_000),
			redirect: "error",
		});
		if (!response.ok || !response.body)
			throw Error(`${name}: HTTP ${response.status}`);
		await writeFile(file, response.body);
	}
	if (hash("sha256", await readFile(file)) !== digest)
		throw Error(`Archive mismatch: ${name}`);
	execFileSync(tar, ["-xf", file, "-C", work, ...members], {
		timeout: 120_000,
	});
}

async function install(work: string, arch: "x64" | "arm64") {
	// 保留工作区锁文件里的嵌套依赖，包括 Pi 自己的 ws 和 semver。只替换临时安装的工作区链接。
	const workspace = join(work, "apps", "roam");
	await mkdir(workspace, { recursive: true });
	for (const file of [
		"package.json",
		"package-lock.json",
		"apps/roam/package.json",
	])
		await copyFile(join(REPOSITORY, file), join(work, file));
	npm(work, [
		"ci",
		"--ignore-scripts",
		"--omit=dev",
		"--no-bin-links",
		"--no-audit",
		"--no-fund",
		"--os=win32",
		`--cpu=${arch}`,
	]);
	const modules = join(work, "node_modules");
	const scope = join(modules, "@earendil-works");
	const roam = join(scope, "pi-roam");
	if (!(await lstat(roam)).isSymbolicLink())
		throw Error("Expected the Pi workspace link");
	await unlink(roam);
	await rm(join(modules, ".package-lock.json"));
	execFileSync(
		process.execPath,
		[join(REPOSITORY, "scripts/fix-deps.mjs"), scope, "--desktop"],
		{ timeout: 60_000, stdio: "inherit" },
	);
	const [pack] = JSON.parse(
		npm(ROAM, [
			"pack",
			"--ignore-scripts",
			"--json",
			"--pack-destination",
			work,
		]),
	);
	execFileSync(tar, ["-xf", join(work, pack.filename), "-C", work], {
		timeout: 120_000,
	});
	await rename(join(work, "package"), roam);
	const nested = join(workspace, "node_modules");
	if (lstatSync(nested, { throwIfNoEntry: false }))
		await rename(nested, join(roam, "node_modules"));
	// 只构建临时副本的 dist，避免带入旧产物，也不删除开发机已有的 dist。
	await buildRelease(join(roam, "dist"));
	await bundleWindowsPlugins(
		REPOSITORY,
		roam,
		chromeVersion,
		join(work, "chrome-headless-shell-win64"),
	);
	await writeFile(
		join(roam, "build.json"),
		JSON.stringify({ build: new Date().toISOString().replace(/\D/g, "") }),
	);
	for (const file of [
		join(modules, "@esbuild", `win32-${arch}`, "esbuild.exe"),
		join(scope, "pi-env", "bin", daemonPath(`windows-${arch}`)),
		join(roam, "dist", "pi-roam.js"),
	])
		if (!(await lstat(file)).isFile())
			throw Error(`Missing runtime program: ${file}`);
	return modules;
}

const { values } = parseArgs({
	options: {
		arch: { type: "string" },
		out: { type: "string" },
		archives: { type: "string" },
	},
});
const { arch, archives } = values;
if ((arch !== "x64" && arch !== "arm64") || !values.out)
	throw Error(
		"npm run windows:runtime -- --arch x64|arm64 --out <new directory> [--archives <folder>]",
	);
const out = resolve(values.out);
const pinText = await readFile(
	join(REPOSITORY, "apps/roam-mac/scripts/pins/pins.env"),
	"utf8",
);
const pins = nodePins(pinText.replaceAll("\r\n", "\n"));
const node = `node-${pins.version}-win-${arch}`;
const pin = pins.hashes[`windows-${arch}`];
await mkdir(dirname(out), { recursive: true });
if (lstatSync(out, { throwIfNoEntry: false }))
	throw Error(`Output already exists: ${out}`);
const work = await mkdtemp(join(dirname(out), ".hooty-"));
try {
	await unpack(
		work,
		`https://nodejs.org/dist/${pins.version}/${node}.zip`,
		pin.archive,
		archives,
		[`${node}/node.exe`, `${node}/LICENSE`],
	);
	const exe = join(work, node, "node.exe");
	if (hash("sha256", await readFile(exe)) !== pin.binary)
		throw Error("node.exe mismatch");
	if (process.version !== pins.version)
		throw Error(`Build with Node ${pins.version}`);
	// 该版本的 Headless Shell 仅发布 win32 和 win64。两种系统都使用 win64，Node 和 pi-env 则用本机架构。
	await unpack(
		work,
		`https://storage.googleapis.com/chrome-for-testing-public/${chromeVersion}/win64/chrome-headless-shell-win64.zip`,
		chromeHash,
		archives,
	);
	const modules = await install(work, arch);
	const runtime = join(work, "runtime");
	await mkdir(runtime);
	await rename(exe, join(runtime, "node.exe"));
	await rename(join(work, node, "LICENSE"), join(runtime, "LICENSE.node"));
	await rename(
		join(work, "chrome-headless-shell-win64"),
		join(runtime, "chromium"),
	);
	await rename(modules, join(runtime, "node_modules"));
	await rename(runtime, out);
	console.log(`Hooty win-${arch} ${out}`);
} finally {
	await rm(work, { recursive: true, force: true });
}
