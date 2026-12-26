import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	PHONE,
} from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

const frame = "[data-coding-session]";
const active = `${q(frame)}?.dataset.codingSession`;
const fork =
	"[data-transcript-answer-foot] [data-transcript-action=fork]:not(:disabled)";
const own = "[data-transcript-user=own]";
const answer = "[data-transcript-answer-foot]";
const ready = `${has(answer)} && ${has(`${own} [data-transcript-action=edit]:not(:disabled)`)} && ${has(fork)}`;
const row = (id: string) => `[data-coding-row='${id}']`;
const text = (value: string) =>
	`${q(frame)}?.innerText.includes(${JSON.stringify(value)})`;

for (const size of [DESKTOP, PHONE]) {
	it(
		`从选中的用户消息或 AI 回复分叉：只保留选中位置及之前的历史、侧边栏独立切换 (${size === DESKTOP ? "电脑" : "手机"})`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size, [
				"first response",
				"second response",
				"third response",
			]);
			const b = page.browser;
			const send = async (message: string, area = frame) => {
				await b.type(`${area} [data-message]`, message);
				await b.click(`${area} [data-composer-send]:not([data-disabled])`);
			};
			const rail = async () => {
				if (size === PHONE) await b.click("[data-coding-rail-open]");
			};
			try {
				await page.open("/");
				await b.wait(has(START));
				await send("original question", START);
				await b.wait(`${ready} && ${text("first response")}`);
				const original = await b.evaluate<string>(active);
				await send("remove this question");
				await b.wait(`${ready} && ${text("second response")}`);
				await b.evaluate(
					`Array.from(document.querySelectorAll('${own} [data-transcript-action=rewind]')).at(-1).click()`,
				);
				await b.wait(has("[data-things-confirm-go]"));
				await b.click("[data-things-confirm-go]");
				await b.wait(
					`${ready} && !${text("second response")} && !${has("[data-things-confirm-go]")}`,
				);
				// 从第一条 AI 回复分叉，已有的第二轮不应跟过来。
				await send("later question");
				await b.wait(
					`${ready} && ${text("second response")} && document.querySelectorAll('${fork}').length === 2`,
				);
				assert.ok(
					await b.evaluate(
						`${q(fork)}.checkVisibility({visibilityProperty:true})`,
					),
				);
				await b.click(fork);
				await b.wait(`(${active} && ${active} !== '${original}' && ${ready})`);
				const copy = await b.evaluate<string>(active);
				assert.notEqual(copy, original);
				await b.wait(has("[data-coding-here]"));
				assert.ok(!(await b.evaluate(has("[data-coding-here-glyph=lock]"))));
				await b.reload();
				await b.wait(
					`${ready} && ${text("first response")} && ${text("original question")}`,
				);
				assert.ok(
					await b.evaluate(
						`!${text("remove this question")} && !${text("later question")} && !${text("second response")}`,
					),
				);
				assert.equal(
					await b.evaluate(`document.querySelectorAll('${answer}').length`),
					1,
				);
				await send("only in copy");
				// Faux 根据实际请求里的历史回复数选择下一条，不能只复制显示内容。
				await b.wait(
					`${ready} && ${text("second response")} && ${text("only in copy")}`,
				);
				await rail();
				await b.wait(`${has(row(original))} && ${has(row(copy))}`);
				assert.notEqual(
					await b.evaluate(`${q(row(original))}.innerText`),
					await b.evaluate(`${q(row(copy))}.innerText`),
				);
				await b.click(row(original));
				await b.wait(
					`${active} === '${original}' && ${ready} && ${text("first response")}`,
				);
				assert.ok(
					await b.evaluate(
						`!${text("only in copy")} && ${text("later question")} && ${text("second response")}`,
					),
				);
				await send("only in original");
				await b.wait(`${ready} && ${text("third response")}`);
				await rail();
				await b.wait(has(row(copy)));
				await b.click(row(copy));
				await b.wait(
					`${active} === '${copy}' && ${ready} && ${text("only in copy")}`,
				);
				assert.ok(
					await b.evaluate(
						`!${text("only in original")} && !${has("[data-transcript-branches]")}`,
					),
				);
				// 编辑复制过来的第一条消息也只修改副本，不另建会话。
				await b.click(`${own} [data-transcript-action=edit]:not(:disabled)`);
				await b.wait(
					`${has("[data-cancel-edit]")} && ${q(`${frame} [data-message]`)}?.textContent === 'original question'`,
				);
				await send(" edited");
				await b.wait(
					`${active} === '${copy}' && ${ready} && ${text("question edited")} && !${text("only in copy")}`,
				);
				await rail();
				await b.wait(has(row(original)));
				await b.click(row(original));
				await b.wait(
					`${active} === '${original}' && ${ready} && ${text("only in original")}`,
				);
				assert.ok(await b.evaluate(`!${text("question edited")}`));
				// 从第二条用户提问分叉：第一轮和第二个问题都在，但没有第二个回答和第三轮。
				const userFork = `${own} [data-transcript-action=fork]:not(:disabled)`;
				await b.wait(`document.querySelectorAll('${userFork}').length === 3`);
				await b.evaluate(`document.querySelectorAll('${userFork}')[1].click()`);
				await b.wait(
					`${active} && ${active} !== '${original}' && ${ready} && ${text("later question")}`,
				);
				assert.notEqual(await b.evaluate(active), copy);
				assert.ok(
					await b.evaluate(
						`${text("first response")} && !${text("remove this question")} && !${text("second response")} && !${text("only in original")}`,
					),
				);
				assert.equal(
					await b.evaluate(`document.querySelectorAll('${own}').length`),
					2,
				);
				await send("continue here");
				await b.wait(
					`${ready} && ${text("second response")} && ${text("continue here")}`,
				);
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}
