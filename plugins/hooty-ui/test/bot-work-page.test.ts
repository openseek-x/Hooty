// 从真正的输入框发起，脚本模型只用于使该轮完成。跨会话入口、分栏和手机返回都走宿主导航。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP, PHONE, person } from "@earendil-works/pi-roam/v1/testing";
import { Notebook } from "../bot-work.ts";
import { has, open, q, START } from "./open.ts";

const session = `${q("[data-coding-session]")}?.dataset.codingSession`;
const pending = "[data-bot-pending=hooty]";
const field = "[data-paper-text]";
const reply = "[data-transcript-action=paper]";
const question = "明天交初稿";
const ready = `${q(field)}?.value`;
for (const size of [DESKTOP, PHONE]) {
	const phone = size === PHONE;
	it(`在 Hooty 主聊天展开、采纳、复制和重开文稿（${phone ? "手机" : "桌面"}）`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, ["知道了"]);
		const b = page.browser;
		try {
			await page.open("/");
			await b.wait(has(START));
			await b.type(`${START} [data-message]`, question);
			await b.click(`${START} [data-composer-send]:not([data-disabled])`);
			await b.wait(has(reply));
			const source = await b.evaluate<string>(session);
			if (phone) {
				await b.click("[data-coding-rail-open]");
				await b.wait(
					`${has("[data-coding-drawer]")} && ${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`,
				);
			}
			await b.wait(has(pending));
			await b.click("[data-bot-chat=hooty]");
			await b.wait(has("[data-work-toggle][aria-expanded=false]"));
			assert.equal(await b.evaluate(has("[data-work-preview]")), false);
			assert.equal(await b.evaluate(has("[data-bot-pending=plan]")), false);
			await b.click("[data-work-toggle]");
			await b.wait(`${has("[data-work-source]")} && ${q("[data-work-preview]")}?.innerText.includes("${question}")`);
			const to = await b.evaluate<string>(session);
			assert.notEqual(to, source);
			await b.click("[data-work-action=adopt]");
			await b.wait(`!${q("[data-work-card]")} && ${ready}?.includes("${question}")`);
			await b.wait(`!${q(pending)}`);
			const text = await b.evaluate<string>(ready);
			assert.equal(text.split(question).length, 2);
			await b.call("Browser.grantPermissions", {
				browserContextId: b.context,
				origin: new URL(await b.evaluate<string>("location.href")).origin,
				permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
			});
			await b.click("[data-paper-copy]");
			await b.wait(has("[data-paper-copy][data-copy-state=copied]"));
			assert.equal(await b.evaluate("navigator.clipboard.readText()"), text);
			await b.reload();
			await b.wait(`${session}==='${to}' && ${ready}===${JSON.stringify(text)}`);
			assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
			if (phone) {
				await b.back();
				await b.wait(`${session}==='${to}' && ${has("[data-bot-paper]")}`);
			}
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it(`回复先进入草稿，手动保存再重开（${phone ? "手机" : "桌面"}）`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, ["first answer"]);
		const b = page.browser;
		try {
			await page.open("/");
			await b.wait(has(START));
			await b.type(`${START} [data-message]`, "Hi");
			await b.click(`${START} [data-composer-send]:not([data-disabled])`);
			await b.click(reply);
			await b.wait(`${ready}==="first answer" && ${has("[data-paper-save]:not(:disabled)")}`);
			await b.type(field, " changed");
			await b.wait(`${ready}?.includes("changed")`);
			const text = await b.evaluate<string>(ready);
			await b.click("[data-paper-save]");
			await b.wait(`${has("[data-paper-save]:disabled")} && !${q("[data-paper-revert]")}`);
			await b.reload();
			await b.wait(`${ready}===${JSON.stringify(text)}`);
			if (!phone) {
				const original = await b.evaluate<string>(session);
				await b.click("[data-transcript-answer-foot] [data-transcript-action=fork]:not(:disabled)");
				await b.wait(`${session} && ${session}!=='${original}' && ${has("[data-bot-paper]")}`);
				await b.click("[data-bot-paper]");
				await b.wait(`${ready}===''`);
			}
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});
}

it("回退原消息撤下侧栏和设置中的同一条建议", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["知道了"]);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.type(`${START} [data-message]`, question);
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.wait(has(pending));
		await b.click("[data-bot-manage]");
		await b.wait(has(`[data-me-shown=bots] ${pending}`));
		await b.escape();
		await b.wait(`!${q("[data-me]")}`);
		await b.click("[data-transcript-user=own] [data-transcript-action=rewind]");
		await b.click("[data-things-confirm-go]");
		await b.wait(`!${q(pending)} && !${q("[data-transcript-answer-foot]")}`);
		await b.click("[data-bot-manage]");
		await b.wait(has("[data-me-shown=bots] [data-bot-edit=plan]"));
		assert.equal(await b.evaluate(has(pending)), false);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("另一个窗口先保存时，当前编辑区保留内容，确认放弃后才载入新版本", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["draft"]);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.type(`${START} [data-message]`, "Hello");
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.click(reply);
		await b.wait(`${ready}==='draft'`);
		await b.type(field, " local");
		await b.wait(`${ready}?.includes('local')`);
		const mine = await b.evaluate<string>(ready);
		const current = await b.evaluate<SessionId>(session);
		const another = await page.server.client(page.as, context);
		await another.root(async (ctx) => {
			const note = await ctx.get(Notebook, { session: current });
			await note.save({ text: "saved elsewhere", revision: 0 }, ctx);
		}, context);
		await b.wait(`${has("[data-paper-save]:disabled")} && ${has("[data-paper-revert]")}`);
		assert.equal(await b.evaluate(ready), mine);
		await b.click("[data-paper-revert]");
		await b.click("[data-things-confirm-go]");
		await b.wait(`${ready}==='saved elsewhere'`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
it("日期未定时先询问，列出后仍可忽略，原会话可回看，不会代填文稿", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["知道了"]);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.type(`${START} [data-message]`, "日期还没定");
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.wait(has("[data-bot-pending=hooty]"));
		const source = await b.evaluate<string>(session);
		await b.click("[data-bot-chat=hooty]");
		await b.click("[data-work-toggle]");
		await b.wait(has("[data-work-action=list]"));
		assert.equal(await b.evaluate(has("[data-work-preview]")), false);
		await b.click("[data-work-source]");
		await b.wait(`${session}==='${source}' && ${has(reply)}`);
		await b.click("[data-bot-chat=hooty]");
		await b.click("[data-work-toggle]");
		await b.click("[data-work-action=list]");
		await b.wait(`${q("[data-work-preview]")}?.textContent.includes('日期还没定')`);
		await b.click("[data-work-action=dismiss]");
		await b.wait(`!${q("[data-work-card]")} && !${q("[data-bot-pending=hooty]")}`);
		await b.click("[data-bot-paper]");
		await b.wait(`${ready}===''`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

for (const size of [DESKTOP, PHONE]) {
	it(`共享普通会话就地跟进与采纳（${size === PHONE ? "手机" : "桌面"}）`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, ["已开始", "已收到"]);
		const b = page.browser;
		try {
			const guest = await person(page.server, { name: "小周", in: [] }, context);
			await page.open("/");
			await b.wait(has(START));
			await b.type(`${START} [data-message]`, "起始话题");
			await b.click(`${START} [data-composer-send]:not([data-disabled])`);
			await b.wait(has("[data-bot-paper]"));
			await b.wait(
				`${has("[data-transcript-action=paper]")} && ${q("[data-coding-session]")}.innerText.includes("已开始")`,
			);
			const id = await b.evaluate<SessionId>(session);
			await (await page.server.client(page.as, context)).root(async (ctx) => {
				await withTicks(await ctx.get(Workspace, { workspace: id }), "share")!.setRole(
					{ party: { kind: "person", person: guest.person }, role: "participant" },
					ctx,
				);
			}, context);
			await b.wait(has("[data-shared-draft]"));
			await b.type("[data-coding-session] [data-message]", "@小周 明天确认终稿");
			await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
			await b.wait(has("[data-shared-adopt]"));
			assert.ok(await b.evaluate(`${q("[data-shared-offer]")}.innerText.includes("@小周")`));
			await b.click("[data-shared-adopt]");
			await b.wait(`!${q("[data-shared-adopt]")}`);
			await b.click("[data-shared-draft]");
			await b.wait(has("[data-shared-note]"));
			assert.ok(await b.evaluate(`${q("[data-shared-note]")}.textContent.includes("小周 · 明天确认终稿")`));
			await b.escape();
			await b.wait(`!${q("[data-shared-note]")}`);
			await b.click("[data-transcript-action=shared-paper]");
			await b.wait(`${q("[data-shared-input]")}?.value.includes('已开始')`);
			if (size === DESKTOP) {
				await b.escape();
				await b.wait(`!${q("[data-shared-note]")}`);
				await b.click("[data-bot-chat=hooty]");
				await b.wait(`${session} && ${session}!=='${id}' && ${has("[data-bot-paper]")}`);
				await b.back();
				await b.wait(`${session}==='${id}' && ${has("[data-shared-draft]")}`);
				await b.click("[data-shared-draft]");
				await b.wait(has("[data-shared-input]"));
				assert.equal(await b.evaluate(`${q("[data-shared-input]")}.value`), "已开始");
				await b.click("[data-shared-access]");
				const member = `[data-shared-member="${page.as.person}"]`;
				await b.click(`${member}[aria-pressed=true]`);
				await b.wait(`!${q("[data-shared-input]")}`);
				assert.ok(await b.evaluate(has("[data-shared-note]")));
				await b.click(`${member}[aria-pressed=false]`);
				await b.wait(`${q("[data-shared-input]")}?.value==="已开始"`);
			}
			await b.click("[data-shared-save]");
			await b.wait("document.querySelectorAll('[data-shared-note]').length===2");
			assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});
}
