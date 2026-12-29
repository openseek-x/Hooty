// 在临时 Pi 和真实浏览器中检验首条消息交接、独立话题、主聊天和建群。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

const session = `${q("[data-coding-session]")}?.dataset.codingSession`;
const active = "[data-bot-active]";
const chosen = `${q(active)}?.dataset.botActive`;
for (const size of [DESKTOP, PHONE]) {
	it(
		`新建 Bot，保留问题，发送后换回答者，重载后开独立话题（${size === PHONE ? "手机" : "桌面"}）`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size, ["first answer"]);
			const b = page.browser;
			try {
				await page.open("/");
				await b.wait(has("[data-bot-inline-new]"));
				await b.type(`${START} [data-message]`, "first question");
				await b.click("[data-bot-inline-new]");
				await b.click("[data-bot-template=botPlanner]");
				await b.wait(`${q("[data-bot-name]")}?.value === "小步"`);
				await b.click("[data-hooty-bot-dialog] details summary");
				await b.wait(has("[data-bot-memory]"));
				await b.type("[data-bot-memory]", "本人的偏好");
				await b.click("[data-bot-save]");
				await b.wait(`!${q("[data-bot-save]")} && ${has("[data-bot-picker]")}`);
				const selected = await b.evaluate<string>(`${q("[data-bot-picker]")}.dataset.botPicker`);
				assert.ok(selected && selected !== "hooty");
				await b.click(`${START} [data-composer-send]:not([data-disabled])`);
				await b.wait(
					`${chosen} === '${selected}' && ${q("[data-coding-session]")}?.innerText.includes("first answer")`,
				);
				await b.wait(`${q("[data-bot-byline]")}?.textContent.includes('小步')`);
				const original = await b.evaluate<string>(session);
				// 手机端回复结束时停止控件收起，回答者按钮会下移。等发送控件恢复后再点。
				await b.wait(has("[data-coding-session] [data-composer-send]"));
				await b.click("[data-bot-active] [data-bot-picker]");
				await b.click("[data-bot-pick=hooty]");
				await b.wait(`${chosen}==='hooty'`);
				await b.reload();
				await b.wait(`${chosen}==='hooty' && ${session}==='${original}'`);
				await b.wait(`${q("[data-bot-byline]")}?.textContent.includes('小步')`);
				await b.click("[data-bot-topic]:not(:disabled)");
				await b.wait(`${session} && ${session}!=='${original}' && ${chosen}==='hooty'`);
				assert.ok(!(await b.evaluate(`${q("[data-coding-session]")}.innerText.includes("first answer")`)));
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}

it("侧栏和设置共用目录，建群停留在原会话且只列入选的 Bot", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has("[data-bot-manage]"));
		await b.click("[data-bot-manage]");
		await b.wait(has("[data-me-shown=bots] [data-bot-edit=ideas]"));
		await b.escape();
		await b.wait(`!${q("[data-me]")}`);
		await b.click("[data-bot-chat=ideas]");
		await b.wait(`${chosen}==='ideas'`);
		const home = await b.evaluate<string>(session);
		await b.click("[data-bot-add]");
		await b.click("[data-bot-group]");
		await b.type("[data-bot-room-name]", "讨论组");
		await b.click("[data-bot-room-create]");
		await b.wait(`${chosen}==='hooty' && !${q("[data-bot-room-name]")}`);
		assert.notEqual(await b.evaluate(session), home);
		await b.click("[data-bot-picker]");
		await b.wait(has("[data-bot-pick=hooty]"));
		assert.equal(await b.evaluate("document.querySelectorAll('[data-bot-pick]').length"), 1);
		await b.escape();
		await b.click("[data-bot-chat=ideas]");
		await b.wait(`${chosen}==='ideas' && ${session}==='${home}'`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("侧栏创建进入主聊天，设置创建留在列表，试聊和模板草稿不会发送消息", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["from my bot"]);
	const b = page.browser;
	try {
		await page.open("/");
		await b.click("[data-bot-add]");
		await b.click("[data-bot-new]");
		const name = "[data-bot-name]";
		const disabled = `${q("[data-bot-save]")}?.disabled`;
		await b.wait(disabled);
		await b.type(name, "  hOoty ");
		await b.wait(`${disabled} && ${q(name)}?.getAttribute("aria-invalid")==="true"`);
		await b.click("[data-bot-template=botCreative]");
		await b.type("[data-bot-trial]", "Try it");
		await b.enter();
		await b.wait(has("[data-hooty-bot-dialog] output"));
		await b.click("[data-bot-reset]");
		await b.wait(`!${q("[data-hooty-bot-dialog] output")}`);
		await b.click("[data-bot-template=botCustom]");
		await b.wait(`${q(name)}?.value==="  hOoty "`);
		await b.click("[data-bot-cancel]");
		await b.wait(`!${q(name)} && ${has(START)}`);
		assert.equal(await b.evaluate("document.querySelectorAll('[data-bot-chat]').length"), 3);
		await b.click("[data-bot-add]");
		await b.click("[data-bot-new]");
		await b.type(name, "Check");
		await b.click("[data-bot-save]");
		await b.wait(`${chosen} && ${chosen}!=='hooty' && !${q(name)}`);
		const top = await b.evaluate<string>(session);
		await b.type("[data-coding-session] [data-message]", "Hello");
		await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
		await b.wait(`${q("[data-coding-session]")}?.innerText.includes("from my bot")`);
		await b.click("[data-bot-manage]");
		await b.click("[data-bot-settings-new]");
		await b.click("[data-bot-template=botCoach]");
		await b.click("[data-bot-save]");
		await b.wait(`!${q(name)} && document.querySelectorAll('[data-me-shown=bots] [data-bot-chat]').length === 5`);
		assert.equal(await b.evaluate(session), top);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
