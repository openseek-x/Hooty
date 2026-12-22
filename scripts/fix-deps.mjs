// Pi 发布到 npm 的包写了 `source`（源码）入口，但包里没带源码。Roam 从源码运行时会优先走这个入口，
// 于是找不到文件。装完依赖后把这些入口去掉，让它们用包里编译好的文件。重复运行没有影响。
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const scope = join(import.meta.dirname, "..", "node_modules", "@earendil-works");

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
