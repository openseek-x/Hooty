// 发布工具：没登录就没有；什么时候先问；上传断了、云端忙时用同一张票据再试，不行的原样说出来。
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { publishStep } from "../ask-publish.ts";
import type { Mode } from "../guard.ts";
import { upload } from "../publish-tools.ts";
import { idIn, PUBLISH, type Published } from "../publishing.ts";

const DONE: Published = {
	id: "p_1",
	url: "https://hooty.example/p/p_1",
	title: "周报",
	who: "me",
	published_at: 1,
	expires_at: 2,
	version: 1,
	files: 1,
	bytes: 1,
	blocked: false,
};
const FILES = [
	{ path: "index.html", bytes: new TextEncoder().encode("首页") },
	{ path: "a/空.txt", bytes: new Uint8Array(0) },
	{ path: "b.png", bytes: new Uint8Array([0, 10, 255]) },
];

/** 假的云端：按顺序用 `answers` 回答，记下每次收到的内容。 */
async function uploading(...answers: ((asked: IncomingMessage, answer: ServerResponse) => void)[]) {
	const got: { ticket: string | undefined; body: Buffer }[] = [];
	const server = createServer(async (asked, answer) => {
		const chunks: Buffer[] = [];
		for await (const chunk of asked) chunks.push(chunk as Buffer);
		got.push({ ticket: asked.headers.authorization, body: Buffer.concat(chunks) });
		answers[got.length - 1]!(asked, answer);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/publish/files`;
	const ticket = { ticket: "t1", url, types: [], max_file: 0, max_bytes: 0, max_files: 0, max_path: 0 };
	try {
		return { got, done: await upload(ticket, FILES, context).catch((error: Error) => error) };
	} finally {
		server.closeAllConnections();
		server.close();
	}
}

const says = (status: number, body: object) => (_asked: IncomingMessage, answer: ServerResponse) =>
	void answer.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

it("第一行写文件清单，后面接着每个文件的内容；云端多给几项也认得", { concurrency: true }, async () => {
	const { got, done } = await uploading(says(200, { ...DONE, later: "新加的" }));
	assert.deepEqual(done, DONE);
	const { ticket, body } = got[0]!;
	assert.equal(ticket, "Bearer t1");
	const line = body.indexOf(10);
	assert.deepEqual(JSON.parse(body.subarray(0, line).toString()), {
		files: [
			{ path: "index.html", size: 6 },
			{ path: "a/空.txt", size: 0 },
			{ path: "b.png", size: 3 },
		],
	});
	assert.deepEqual(body.subarray(line + 1), Buffer.from([...Buffer.from("首页"), 0, 10, 255]));
});

it("云端忙、应答丢了就再试，内容和票据都一样", { concurrency: true }, async () => {
	const { got, done } = await uploading(
		says(503, { error: "busy", error_description: "正忙" }),
		(asked) => asked.socket.destroy(),
		says(200, DONE),
	);
	assert.deepEqual(done, DONE);
	assert.equal(got.length, 3);
	for (const each of got) assert.deepEqual(each, got[0]);
});

it("云端说不行就不再试，把它的话原样带出来", { concurrency: true }, async () => {
	const { got, done } = await uploading(says(409, { error: "full", error_description: "你的发布空间满了" }));
	assert.equal(got.length, 1);
	assert.match(String(done), /你的发布空间满了/);
});

it("什么时候先问", async () => {
	const step = publishStep(ids.session("00000000-0000-7000-8000-000000000001"));
	const asks = async (mode: Mode, args: Readonly<Record<string, unknown>>) =>
		(await step(PUBLISH, args)!.look(mode, context)) !== undefined;
	assert.equal(await asks("risky", { path: "a" }), false);
	assert.equal(await asks("risky", { path: "a", who: "team" }), false);
	assert.equal(await asks("risky", { path: "a", who: "anyone" }), true);
	assert.equal(await asks("risky", { update: "p_1", title: "新标题" }), false);
	assert.equal(await asks("all", { path: "a" }), true);
	assert.equal(await asks("off", { path: "a", who: "anyone" }), false);
	assert.equal(step("bash", { command: "ls" }), undefined);
});

it("从链接里认出编号", () => {
	for (const link of ["p_1", " https://hooty.example/p/p_1 ", "https://hooty.example/p/p_1/a/b.html?v=2#c"])
		assert.equal(idIn(link), "p_1");
});
