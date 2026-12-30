// 两端共享同一批 daemon。构建清单留在构建机，安装包只携带 npm 约定的文件。
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

export const release = "1.12.0";
export const build = "202612300100";
export const version = `${release}-build.${build}`;
// 只包含 daemon、package.json 和路径测试夹具的 Git 树，三个修复文件及其测试也在其中。
export const tree = "6de0a1da1e81eda59020115aba17b85d80213d44";
export const artifacts = resolve(import.meta.dirname, "../../.local/pi-env");
export const local = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
export const targets = {
	"darwin-arm64": "aarch64-apple-darwin",
	"darwin-x64": "x86_64-apple-darwin",
	"windows-arm64": "aarch64-pc-windows-msvc",
	"windows-x64": "x86_64-pc-windows-msvc",
	"linux-arm64": "aarch64-unknown-linux-musl",
	"linux-x64": "x86_64-unknown-linux-musl",
	"android-arm64": "aarch64-linux-android",
	"android-x64": "x86_64-linux-android",
};

export function binary(system) {
	return system.startsWith("windows-") ? "pi-env.exe" : "pi-env";
}

export function verifyVersion(file) {
	const printed = execFileSync(file, ["--version"], {
		encoding: "utf8",
		timeout: 10_000,
	}).trim();
	if (printed !== `pi-env ${version}`)
		throw Error(`pi-env 版本不符，实际为 ${printed}，预期 ${version}`);
}

export function manifest(system, bytes) {
	return {
		system,
		version,
		tree,
		sha256: hash("sha256", bytes),
	};
}

// Mac 也会分发 Windows 程序。即使清单和文件一同标错架构，也要在打包前拒绝。
function checkWindowsArch(bytes, system) {
	// DOS 头最后四字节指向 PE 签名，签名后紧跟 COFF 的 Machine 字段。
	const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : 0;
	const machine = system === "windows-arm64" ? 0xaa64 : 0x8664;
	if (
		pe < 64 ||
		pe + 6 > bytes.length ||
		bytes.readUInt16LE(0) !== 0x5a4d ||
		bytes.readUInt32LE(pe) !== 0x4550 ||
		bytes.readUInt16LE(pe + 4) !== machine
	)
		throw Error(`pi-env 的 Windows 程序格式或架构不符，预期 ${system}`);
}

function checked(folder, system) {
	const file = join(folder, binary(system));
	if (!lstatSync(file).isFile()) throw Error(`缺少原生程序 ${file}`);
	const bytes = readFileSync(file);
	if (system.startsWith("windows-")) checkWindowsArch(bytes, system);
	const actual = manifest(system, bytes);
	const saved = JSON.parse(readFileSync(join(folder, "build.json"), "utf8"));
	if (
		!bytes.includes(version) ||
		Object.entries(actual).some(([key, value]) => saved[key] !== value)
	)
		throw Error(`pi-env 构建校验失败，重新构建 ${system}：${file}`);
	return { bytes, ...actual };
}

// npm 装回的原件或上一次安装的同一构建都可重复处理。运行中的程序只看到完整文件。
function replace(file, { bytes, sha256 }) {
	const stat = lstatSync(file);
	if (!stat.isFile()) throw Error(`无效的 pi-env 文件：${file}`);
	if (hash("sha256", readFileSync(file)) === sha256) {
		if (process.platform !== "win32" && (stat.mode & 0o111) !== 0o111)
			chmodSync(file, 0o755);
		return;
	}
	const next = `${file}.hooty-${process.pid}`;
	writeFileSync(next, bytes, { mode: 0o755, flag: "wx" });
	try {
		if (process.platform !== "win32") chmodSync(next, 0o755);
		renameSync(next, file);
	} finally {
		rmSync(next, { force: true });
	}
}

export function installDaemons(dir, mode, from = artifacts) {
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	if (pkg.name !== "@earendil-works/pi-env" || pkg.version !== release)
		throw Error(`请重新核对 pi-env 补丁版本：${pkg.name}@${pkg.version}`);
	const systems = Object.keys(targets).filter(
		(system) =>
			mode === "desktop" || existsSync(join(from, `pi-env-${system}`)),
	);
	// 打包必须先验齐全部目标，不能把 npm 原件标成同一个修复版。
	const files = systems.map((system) => {
		const name = `pi-env-${system}`;
		const folder = join(from, name);
		if (!existsSync(folder)) throw Error(`缺少 ${version} 构建：${folder}`);
		return {
			file: join(dir, "bin", name, binary(system)),
			...checked(folder, system),
		};
	});
	for (const item of files) replace(item.file, item);
	const native = files.find((item) => item.system === local);
	if (native) verifyVersion(native.file);
	if (files.length) console.log(`pi-env ${version}：${systems.join(", ")}`);
	if (mode === "development" && files.length < Object.keys(targets).length)
		console.warn(
			"pi-env 未构建的目标沿用 npm 原件。本机构建请运行 node scripts/pi-env/build.mjs，停用源码实例后运行 npm run setup。",
		);
}
