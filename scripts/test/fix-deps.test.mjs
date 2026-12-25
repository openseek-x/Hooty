// `fix-deps.mjs` 的压缩补丁只改认识的代码：在临时目录里放一份假的 pi-durable，跑脚本的副本。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const CAPPED = `            const options = {
                ...forwarded,
                cacheRetention: "none",
                maxTokens,
                signal: runtime.signal,
            };
`;

/** 假的 pi-durable `version`，压缩代码为 `source`；返回跑一次脚本和读回代码的函数。 */
async function install(t, version, source) {
	const root = await mkdtemp(join(tmpdir(), "hooty-fix-deps-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const durable = join(root, "node_modules/@earendil-works/pi-durable");
	const file = join(durable, "dist/harness/compaction.js");
	await mkdir(join(root, "scripts"), { recursive: true });
	await mkdir(join(durable, "dist/harness"), { recursive: true });
	await cp(join(import.meta.dirname, "../fix-deps.mjs"), join(root, "scripts/fix-deps.mjs"));
	await writeFile(join(durable, "package.json"), JSON.stringify({ name: "@earendil-works/pi-durable", version }));
	await writeFile(file, source);
	return {
		run: () => spawnSync(process.execPath, [join(root, "scripts/fix-deps.mjs")], { encoding: "utf8" }),
		read: () => readFile(file, "utf8"),
	};
}

it("1.11.0 去掉上限，重复运行不再改", async (t) => {
	const { run, read } = await install(t, "1.11.0", CAPPED);
	const first = run();
	assert.equal(first.status, 0, first.stderr);
	const patched = await read();
	assert.doesNotMatch(patched, /^\s*maxTokens,$/m);
	assert.match(patched, /cacheRetention: "none",\n[^]*signal: runtime\.signal,/);
	const second = run();
	assert.equal(second.status, 0, second.stderr);
	assert.equal(second.stdout, "");
	assert.equal(await read(), patched);
});

for (const [name, version, source] of [
	["1.11.0 里找不到要改的代码", "1.11.0", "export {};\n"],
	["1.11.0 里要改的代码出现两次", "1.11.0", CAPPED + CAPPED],
	["别的版本还带着这个上限", "1.12.0", CAPPED],
])
	it(`${name}：报错，不改文件`, async (t) => {
		const { run, read } = await install(t, version, source);
		const { status, stderr } = run();
		assert.notEqual(status, 0);
		assert.match(stderr, /pi-durable/);
		assert.equal(await read(), source);
	});

it("官方已修好的版本：不改", async (t) => {
	const fixed = CAPPED.replace("                maxTokens,\n", "");
	const { run, read } = await install(t, "1.12.0", fixed);
	const { status, stderr } = run();
	assert.equal(status, 0, stderr);
	assert.equal(await read(), fixed);
});
