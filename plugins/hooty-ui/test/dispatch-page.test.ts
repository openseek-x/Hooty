// 桌面与手机都从真实输入框进入，覆盖派工卡在对话和群聊里的布局。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, callsAnswer, DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

const toggle = "[data-dispatch=done] [data-dispatch-toggle]";
const step = "[data-dispatch-step=done]";
const question = "给读书会想三个开场，挑一个最省准备的，帮我列出步骤。";
async function sendGroup(b: Awaited<ReturnType<typeof open>>["browser"], phone: boolean) {
	if (phone) {
		await b.click("[data-coding-rail-open]");
		await b.wait(`${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`);
	}
	await b.click("[data-bot-add]");
	await b.click("[data-bot-group]");
	await b.type("[data-bot-room-name]", "读书会");
	await b.click("[data-room-bot=ideas]");
	await b.click("[data-room-bot=plan]");
	await b.click("[data-bot-room-create]");
	await b.wait(has("[data-room-input]"));
	await b.type("[data-room-input]", `@Hooty ${question}`);
	await b.click("[data-room-send]:not(:disabled)");
}
for (const size of [DESKTOP, PHONE]) {
	const phone = size === PHONE;
	it(`操作结果待核对时展开对应步骤，不显示重试入口 ${phone ? "手机" : "桌面"}`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, [
			callsAnswer([
				{ tool: "hooty__room__append", args: { text: "仅一次" } },
				{ tool: "not_available", args: {} },
			]),
		]);
		const b = page.browser;
		try {
			await page.open("/");
			await b.wait(has(START));
			await sendGroup(b, phone);
			const card = "[data-room-entry=post] [data-dispatch=failed]";
			await b.wait(has(`${card} [data-dispatch-step]`));
			const text = await b.evaluate<string>(`${q(card)}.innerText`);
			assert.match(text, /结果待核对|Verify result|結果待核對/);
			assert.equal(await b.evaluate(has("[data-dispatch-action=retry]")), false);
			assert.equal(await b.evaluate(`${q(card)}.scrollWidth<=${q(card)}.clientWidth+1`), true);
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});
	it(`自动派工在原消息下展开，长产物留在对话列（${phone ? "手机" : "桌面"}）`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, [`选一段喜欢的书摘，读给大家听。${"文字".repeat(50)}`]);
		const b = page.browser;
		try {
			await page.open("/");
			await b.wait(has(START));
			await b.type(`${START} [data-message]`, question);
			await b.click(`${START} [data-composer-send]:not([data-disabled])`);
			await b.wait(has("[data-transcript-action=paper]"));
			await b.settled(toggle);
			assert.equal(await b.evaluate(`${q(toggle)}.getAttribute("aria-expanded")`), "false");
			await b.click(toggle);
			await b.wait(has(step));
			assert.equal(await b.evaluate(`document.querySelectorAll("${step}").length`), 2);
			assert.equal(await b.evaluate(`${q(step)}.innerText.includes("书摘")`), true);
			assert.equal(
				await b.evaluate(`${q("[data-dispatch]")}.scrollWidth<=${q("[data-dispatch]")}.clientWidth+1`),
				true,
			);
			// 详情展开后宿主按消息列的新高度贴底，等滚动完成且按钮仍可点再收起。
			await b.wait(
				`(() => { const s = ${q("[data-transcript-scroller]")}; return s.scrollHeight - s.clientHeight - s.scrollTop <= 4; })()`,
			);
			await b.settled(toggle);
			await b.click(toggle);
			await b.wait(`!${q(step)}`);
			await sendGroup(b, phone);
			await b.wait(has("[data-room-entry=reply]"));
			await b.settled(`[data-room-entry=post] ${toggle}`);
			await b.click(`[data-room-entry=post] ${toggle}`);
			await b.wait(has(`[data-room-entry=post] ${step}`));
			assert.equal(await b.evaluate(`document.querySelectorAll("[data-room-entry=post] ${step}").length`), 2);
			assert.equal(await b.evaluate(has("[data-room-entry=offer]")), false);
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});
}
