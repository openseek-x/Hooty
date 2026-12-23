// 不登录就是纯本地：能聊天、能进设置，云端一个请求都收不到，网页也不连别的地址，也不催人登录。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { has, open, START } from "./open.ts";

it("不登录能完整用，云端收到 0 个请求", { skip: BROWSER_SKIP }, async (t) => {
	// 假的云端，只记谁来过。
	const asked: string[] = [];
	const cloud = createServer((request, answer) => {
		asked.push(`${request.method} ${request.url}`);
		answer.writeHead(404).end();
	});
	cloud.on("upgrade", (request, socket) => {
		asked.push(`WebSocket ${request.url}`);
		socket.destroy();
	});
	await new Promise<void>((done) => cloud.listen(0, "127.0.0.1", done));
	const origin = `http://127.0.0.1:${(cloud.address() as AddressInfo).port}`;
	process.env.PI_ROAM_RADIUS_GATEWAY = origin;
	process.env.PI_ROAM_RADIUS_SHELL = origin;
	t.after(() => {
		delete process.env.PI_ROAM_RADIUS_GATEWAY;
		delete process.env.PI_ROAM_RADIUS_SHELL;
		cloud.closeAllConnections();
		cloud.close();
	});

	const page = await open(DESKTOP);
	t.after(() => page.close(context));
	const { browser } = page;
	await page.open("/");
	await browser.wait(has(START));
	await browser.type(`${START} [data-message]`, "你好");
	await browser.click(`${START} [data-composer-send]:not([data-disabled])`);
	await browser.wait(`document.body.textContent.includes("hooty-answer")`);
	await page.open("/-/~settings");
	await browser.wait(`document.querySelector("main, [data-settings]") !== null`);

	// 后台要连的话，启动后几秒内就会连。
	await sleep(3000);
	assert.deepEqual(asked, []);
	const elsewhere = await browser.evaluate(
		`performance.getEntriesByType("resource").map((entry) => new URL(entry.name).origin).filter((from) => from !== location.origin)`,
	);
	assert.deepEqual(elsewhere, []);
});
