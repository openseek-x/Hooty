// 发布前挑文件：什么该传、什么不该传、什么直接拒绝，和发出去不能用的写法有没有提醒。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { type Limits, pick } from "../publish-files.ts";
import { notesOn } from "../publish-notes.ts";

const LIMITS: Limits = {
	types: ["html", "js", "json", "md", "png", "txt"],
	max_file: 100_000,
	max_bytes: 150_000,
	max_files: 5,
	max_path: 40,
};

let folder: string;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "hooty-publish-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function put(files: Readonly<Record<string, string | Uint8Array>>): Promise<void> {
	for (const [name, content] of Object.entries(files)) {
		await mkdir(dirname(join(folder, name)), { recursive: true });
		await writeFile(join(folder, name), content);
	}
}

const picking = (path = ".", limits = LIMITS) => pick(new NodeExecutionEnv({ cwd: folder }), path, limits, context);
const refused = (path: string, why: RegExp, limits = LIMITS) => assert.rejects(picking(path, limits), why);

it("文件夹里能发的都带上，位置不变；隐藏的、依赖、快捷方式、不收的类型跳过并说出来", async () => {
	await put({
		"index.html": "首页",
		"图/a.png": new Uint8Array([0, 255, 1]),
		".env": "KEY=1",
		".git/config": "x",
		"node_modules/x/index.js": "x",
		"setup.exe": "x",
		".DS_Store": "x",
	});
	await writeFile(join(dirname(folder), "hooty-outside.txt"), "别的文件");
	await symlink(join(dirname(folder), "hooty-outside.txt"), join(folder, "outside.txt"));
	await symlink(dirname(folder), join(folder, "up"));
	try {
		const { files, leftOut, name } = await picking();
		assert.equal(join(dirname(folder), name), folder);
		assert.deepEqual(
			files.map(({ path }) => path),
			["index.html", "图/a.png"],
		);
		assert.deepEqual([...files[1]!.bytes], [0, 255, 1]);
		assert.deepEqual([...leftOut].sort(), [".env", ".git/", "node_modules/", "outside.txt", "setup.exe", "up"]);
	} finally {
		await rm(join(dirname(folder), "hooty-outside.txt"));
	}
});

it("点名发一个文件：正常的能发，不该发的直接说不行", async () => {
	await put({ "a.md": "你好", ".env": "x", "a.exe": "x", noext: "x", "很长很长很长很长很长很长很长很长.md": "x" });
	await symlink(join(folder, "a.md"), join(folder, "b.md"));
	const { files } = await picking("a.md");
	assert.equal(files[0]!.path, "a.md");
	await refused(".env", /stay private/);
	await refused("a.exe", /type of file/);
	await refused("noext", /type of file/);
	await refused("b.md", /symbolic link/);
	await refused("很长很长很长很长很长很长很长很长.md", /can't be part of a link/);
	await refused("none.md", /ENOENT|not found|no such/i);
});

it("里面有真的私钥就整个不发；只提到它的文章照发", async () => {
	const key = `-----BEGIN RSA PRIVATE KEY-----\n${"QUJD".repeat(16)}\n`;
	await put({ "index.html": "首页", "talk.md": "开头是 `-----BEGIN PRIVATE KEY-----` 的就是私钥。" });
	assert.equal((await picking()).files.length, 2);
	await put({ "account.json": JSON.stringify({ key }) });
	await refused(".", /account\.json holds a private key/);
	await put({ "account.json": "{}", "key.txt": key });
	await refused(".", /key\.txt holds a private key/);
});

it("太大、太多、没有首页、什么都没有，都在传之前说清楚", async () => {
	await put({ "a.txt": "x", "b.txt": "y" });
	await refused(".", /index\.html or index\.md/);
	await put({ "index.md": "x".repeat(100_001) });
	await refused(".", /index\.md is too large/);
	await put({ "index.md": "x".repeat(90_000), "a.txt": "x".repeat(90_000) });
	await refused(".", /Too large/);
	await put({ "index.md": "x", "a.txt": "x", "c.txt": "x", "d.txt": "x", "e.txt": "x" });
	await refused(".", /more than 5 files/);
	await mkdir(join(folder, "empty"));
	await refused("empty", /nothing that can be published/);
	// 只有一个文件的文件夹不用首页。
	await put({ "one/a.txt": "x" });
	assert.deepEqual(
		(await picking("one")).files.map(({ path }) => path),
		["a.txt"],
	);
});

it("提醒发出去不能用的写法，正常的不提醒", () => {
	const notes = (files: Readonly<Record<string, string>>) =>
		notesOn(Object.entries(files).map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) })));
	assert.deepEqual(
		notes({
			"index.html": `<link href="./look/a.css?v=1"><img src="图%201.png"><a href="docs/">说明</a><a href="#top">上</a>
				<a href="https://example.com/x.html">外面</a><img src="data:image/png;base64,AA"><script src="//cdn.example.com/a.js"></script>`,
			"look/a.css": "",
			"图 1.png": "",
			"docs/index.html": `<a href="../index.html">回去</a>`,
			"a.md": "[外面](https://example.com) ![图](图%201.png)",
		}),
		[],
	);
	const [stores, rooted, missing, ...more] = notes({
		"a/index.html": `<script>localStorage.x = document.cookie; localStorage.y = 1</script><script src="/assets/app.js"></script><img src="b.png">`,
	});
	assert.match(stores!, /^a\/index\.html uses localStorage, document\.cookie,/);
	assert.match(rooted!, /refers to \/assets\/app\.js\. .*relative/);
	assert.match(missing!, /refers to b\.png, which wasn't published/);
	assert.deepEqual(more, []);
	assert.match(notes({ "a.md": "![图](images/x.png)" })[0]!, /images\/x\.png/);
});
