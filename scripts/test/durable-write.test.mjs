// 对实际安装的执行环境和工具做文件回归，升级到已修复的 Pi 后仍保留。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createEditTool, createWriteTool } from "@earendil-works/pi-durable/tools";

function fixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), "hooty-write-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const file = join(cwd, "file.txt");
	writeFileSync(file, "old");
	return { env: new NodeExecutionEnv({ cwd }), file };
}

for (const when of ["调用前", "等待父目录时"]) {
	it(`${when}取消写入，原文件不变`, async (t) => {
		const { env, file } = fixture(t);
		const controller = new AbortController();
		if (when === "调用前") controller.abort();
		const writing = env.writeFile(file, "new", withAbortSignal(controller.signal, context));
		controller.abort();
		const result = await writing;
		assert.equal(result.ok, false);
		assert.equal(result.error.code, "aborted");
		assert.equal(readFileSync(file, "utf8"), "old");
	});
}

it("覆盖已开始后取消，32 MiB 的新内容仍逐字节完整写入", async (t) => {
	const { env, file } = fixture(t);
	const content = Buffer.alloc(32 * 1024 * 1024, "n");
	const controller = new AbortController();
	const originalSize = statSync(file).size;
	let settled = false;
	const writing = env.writeFile(file, content, withAbortSignal(controller.signal, context)).finally(() => {
		settled = true;
	});
	// 文件大小第一次改变说明已截断或正在分块写入。不能靠固定延时猜测取消时机。
	while (!settled && statSync(file).size === originalSize) await setImmediate();
	const atAbort = statSync(file).size;
	controller.abort();
	const result = await writing;
	assert.ok(atAbort !== originalSize && atAbort < content.length, `取消时文件大小为 ${atAbort}`);
	assert.deepEqual(result, { ok: true, value: undefined });
	assert.ok(readFileSync(file).equals(content), "写入结果必须与完整缓冲区一致");
});

it("正常 write 和 edit 通过工具写入文件，保留中文和换行符", async (t) => {
	const { env, file } = fixture(t);
	const content = "第一行\r\n第二行\r\n";
	await createWriteTool().execute({ path: file, content }, { env }, context);
	assert.equal(readFileSync(file, "utf8"), content);
	const edits = [{ oldText: "第二行", newText: "已修改" }];
	await createEditTool().execute({ path: file, edits }, { env }, context);
	assert.equal(readFileSync(file, "utf8"), "第一行\r\n已修改\r\n");
});
