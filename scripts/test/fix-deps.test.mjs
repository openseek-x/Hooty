// 只在临时安装目录验证补丁脚本。上游正式修复后，保留独立的文件行为回归测试。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const fix = join(import.meta.dirname, "..", "fix-deps.mjs");
const installed = readFileSync(new URL(import.meta.resolve("@earendil-works/pi-durable/env/node")), "utf8");
const published = installed.replace(
	"await writeFile(resolved, content);",
	"await writeFile(resolved, content, { signal });",
);

function install(t, version, source) {
	const scope = mkdtempSync(join(tmpdir(), "hooty-fix-deps-"));
	t.after(() => rmSync(scope, { recursive: true, force: true }));
	const dir = join(scope, "pi-durable");
	const file = join(dir, "dist", "env", "node.js");
	mkdirSync(join(dir, "dist", "env"), { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@earendil-works/pi-durable", version }));
	writeFileSync(file, source);
	return { file, apply: () => execFileSync(process.execPath, [fix, scope], { stdio: "pipe", timeout: 10_000 }) };
}

it("独立安装的 pi-durable 先修复写入，重复执行不重写模块", (t) => {
	const { file, apply } = install(t, "1.12.0", published);
	assert.notEqual(published, installed);
	apply();
	assert.equal(readFileSync(file, "utf8"), installed);
	utimesSync(file, 1, 1);
	apply();
	assert.equal(statSync(file).mtimeMs, 1000);
	assert.equal(readFileSync(file, "utf8"), installed);
});

it("其他版本即便代码相同也不改写", (t) => {
	const { file, apply } = install(t, "1.12.1", published);
	apply();
	assert.equal(readFileSync(file, "utf8"), published);
});

it("同版本的取消检查发生变化时拒绝继续，保留文件", (t) => {
	const changed = published.replace(
		"const afterMkdirAbort = abortResult(signal, resolved);",
		"const afterMkdirAbort = undefined;",
	);
	const { file, apply } = install(t, "1.12.0", changed);
	assert.throws(apply, /NodeExecutionEnv 与发布包不符/);
	assert.equal(readFileSync(file, "utf8"), changed);
});
