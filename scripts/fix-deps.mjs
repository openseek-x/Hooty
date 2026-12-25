// 装完依赖后修两处 Pi 的 npm 包，重复运行没有影响。
//
// 一、Pi 发布到 npm 的包写了 `source`（源码）入口，但包里没带源码。Roam 从源码运行时会优先走这个入口，
// 于是找不到文件。把这些入口去掉，让它们用包里编译好的文件。
//
// 二、pi-durable 1.11.0 压缩长会话时限制了摘要的输出，思考强度高会写不完，会话从此答不了话（见 `uncapSummary`）。
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

const fixed = [];
for (const name of existsSync(scope) ? readdirSync(scope) : []) {
	const dir = join(scope, name);
	// 链接是本仓库自己的 apps/roam，它有源码，不能动。
	if (lstatSync(dir).isSymbolicLink()) continue;
	const file = join(dir, "package.json");
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	if (!dropMissingSource(manifest.exports, dir)) continue;
	writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
	fixed.push(name);
}
if (fixed.length > 0) console.log(`已改用编译好的文件：${fixed.join("、")}`);

/** 摘要请求里的输出上限：`cacheRetention: "none"` 后面单独一行的 `maxTokens`。 */
const SUMMARY_CAP = /^([ \t]*cacheRetention: "none",\n)[ \t]*maxTokens,\n/gm;
const UNCAPPED = "// Hooty：不设 maxTokens，由模型自己的上限决定（Pi #13546）。";

/**
 * 去掉 pi-durable 1.11.0 摘要请求的输出上限，和官方的修复（提交 773096070）效果相同；返回有没有改动。
 * 代码和认识的不一样就报错，免得漏打了还不知道。升级到官方修好的版本后，删掉这个函数和它的测试。
 */
function uncapSummary(dir) {
	if (!existsSync(dir)) return false;
	const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const file = join(dir, "dist", "harness", "compaction.js");
	const source = readFileSync(file, "utf8");
	const caps = source.match(SUMMARY_CAP)?.length ?? 0;
	if (caps === 0 && (version !== "1.11.0" || source.includes(UNCAPPED))) return false;
	if (version !== "1.11.0" || caps !== 1)
		throw new Error(`pi-durable ${version} 的压缩代码和预期不同（找到 ${caps} 处输出上限），请检查 scripts/fix-deps.mjs：${file}`);
	// 先写到旁边再换过去，中途断了也不会留下半个文件。
	const next = `${file}.hooty`;
	writeFileSync(next, source.replace(SUMMARY_CAP, `$1                ${UNCAPPED}\n`));
	renameSync(next, file);
	return true;
}

if (uncapSummary(join(scope, "pi-durable"))) console.log("已去掉 pi-durable 压缩摘要的输出上限");
