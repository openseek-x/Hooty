// 装完依赖后修 Pi 的 npm 包，重复运行没有影响。
//
// Pi 发布到 npm 的包写了 `source`（源码）入口，但包里没带源码。Roam 从源码运行时会优先走这个入口，
// 于是找不到文件。把这些入口去掉，让它们用包里编译好的文件。
import { hash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { installDaemons } from "./pi-env/daemons.mjs";

// 不带参数时修本仓库的 node_modules；带一个参数时修那个目录（打包时对独立安装的 node_modules/@earendil-works 用）。
const scope = process.argv[2]
	? resolve(process.argv[2])
	: join(import.meta.dirname, "..", "node_modules", "@earendil-works");

/** 去掉 `entry` 里各层指向不存在文件的 `source`；返回有没有改动。 */
function dropMissingSource(entry, dir) {
	if (entry === null || typeof entry !== "object") return false;
	let changed = false;
	if (typeof entry.source === "string" && (entry.source.includes("*") || !existsSync(join(dir, entry.source)))) {
		delete entry.source;
		changed = true;
	}
	for (const value of Object.values(entry)) changed = dropMissingSource(value, dir) || changed;
	return changed;
}

/** 打开目标会先清空文件。保留写前两次取消检查，开始覆盖后让本次写入完成。 */
function finishDurableWrite(dir, manifest) {
	if (manifest.name !== "@earendil-works/pi-durable" || manifest.version !== "1.12.0") return;
	const file = join(dir, "dist", "env", "node.js");
	const source = readFileSync(file, "utf8");
	const before = "await writeFile(resolved, content, { signal });";
	const after = "await writeFile(resolved, content);";
	// 只在内存中还原这一行再核对 npm 原件，确保除该调用之外的代码也完全一致。
	const published = source.replace(after, before);
	if (hash("sha256", published) !== "56db636f7864ab8f6039bd004934a795e10b2b424099d67fee3f45d01d90bc20") {
		throw new Error(`pi-durable 1.12.0 的 NodeExecutionEnv 与发布包不符，请核对写入补丁：${file}`);
	}
	if (source !== published) return;
	// 构建和开发可能共用安装目录，不让其他进程读到写了一半的模块。
	const next = `${file}.hooty-${process.pid}`;
	writeFileSync(next, source.replace(before, after), { flag: "wx" });
	renameSync(next, file);
	console.log("已修复 pi-durable 1.12.0 取消写入时文件被截断的问题");
}

const fixed = [];
for (const name of existsSync(scope) ? readdirSync(scope) : []) {
	const dir = join(scope, name);
	// 链接是本仓库自己的 apps/roam，它有源码，不能动。
	if (lstatSync(dir).isSymbolicLink()) continue;
	const file = join(dir, "package.json");
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	if (name === "pi-durable") finishDurableWrite(dir, manifest);
	if (!dropMissingSource(manifest.exports, dir)) continue;
	writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
	fixed.push(name);
}
if (fixed.length > 0) console.log(`已改用编译好的文件：${fixed.join("、")}`);

// 组装桌面包时仅替换独立安装的 daemon，源码目录只修复打包内联的 JS。
if (process.argv[3] === "--desktop") installDaemons(join(scope, "pi-env"), "desktop");
else if (!process.argv[2]) installDaemons(join(scope, "pi-env"), "development");
