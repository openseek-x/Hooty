// 在真实的临时服务和浏览器里走一遍，升级上游后用它判断界面有没有坏。
// 只认 data 标记和算出来的样式，不认文字，所以和界面语言无关。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP, PHONE, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { css, has, open, q, START } from "./open.ts";

it("主页和导览使用 Hooty 图标，打开导览仍保留字标", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/?app=pi.home.app");
		for (const app of ["coding", "pi.onboarding.show-around"]) {
			const glyph = `[data-glyph="${app}"]`;
			await b.wait(has(glyph));
			assert.notEqual(await b.evaluate(css(glyph, "backgroundImage")), "none");
			assert.equal(await b.evaluate(css(`${glyph} i`, "display")), "none");
		}
		await b.click('[data-app-tile="pi.onboarding.show-around"]');
		const hero = "[data-tour-frame] [data-home-hero]";
		await b.wait(has(hero));
		assert.notEqual(await b.evaluate(css(`${hero} [data-symbol]`, "backgroundImage")), "none");
		assert.equal(await b.evaluate(css(`${hero} [data-wordmark] path`, "opacity")), "0");
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：打开就是新会话，侧边栏、输入框、菜单和设置都在", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		// 全新安装打开就是新会话，不再有单独的首页。
		await page.open("/");
		await b.wait(`${has(START)} && ${has("[data-hooty-you]")} && ${has("[data-coding-item-of=session]")}`);

		// 先项目后会话，两组各有名字。
		const kinds = await b.evaluate<string[]>(
			`[...document.querySelectorAll("[data-coding-places] > nav > ul > [data-coding-item-of]")].map((e)=>e.dataset.codingItemOf)`,
		);
		assert.deepEqual(kinds, ["place", "session"]);
		for (const kind of kinds)
			assert.notEqual(await b.evaluate(css(`[data-coding-item-of=${kind}]`, "content", "::before")), '""', kind);

		// 新会话页用自己的提示语；写完能发出去，工作位置和模型还在框里。
		const startHint = await b.evaluate<string>(`${q(`${START} [data-message]`)}.getAttribute("aria-placeholder")`);
		assert.ok(await b.evaluate(has(`${START} [data-coding-start-places] button`)));
		assert.ok(await b.evaluate(has(`${START} [data-providers-model-trigger]`)));
		assert.equal(await b.evaluate(css(`${START} [data-composer-send]`, "borderTopLeftRadius")), "50%");
		await b.type(`${START} [data-message]`, "hello");
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.wait(`${has("[data-coding-session]")} && document.body.textContent.includes("hooty-answer")`);
		assert.notEqual(
			await b.evaluate(`${q("[data-coding-session] [data-message]")}.getAttribute("aria-placeholder")`),
			startHint,
		);
		assert.ok(await b.evaluate(has("[data-composer-footer] [data-sessions-location]")));
		assert.ok(await b.evaluate(has("[data-composer-footer] [data-providers-model-trigger]")));

		// 共享面板能打开，Esc 关掉。
		await b.click("[data-coding-here]");
		await b.wait(has("[role=dialog]"));
		await b.escape();
		await b.wait(`!${has("[role=dialog]")}`);

		// 头像菜单里两档显示，选中的只有一档；换一档会记住。
		await b.click("[data-hooty-you]");
		await b.wait(`document.querySelectorAll("[data-hooty-show]").length===2`);
		await b.click("[data-hooty-show=none]");
		await b.wait(`!${has("[data-hooty-you-menu]")}`);
		await b.click("[data-hooty-you]");
		await b.wait(`${q("[data-hooty-show=none]")}?.getAttribute("aria-checked")==="true"`);
		assert.equal(await b.evaluate(`document.querySelectorAll("[data-hooty-show][aria-checked=true]").length`), 1);
		await b.escape();
		await b.wait(`!${has("[data-hooty-you-menu]")}`);

		// 以前选过“全部”的，再打开时换成“加上文件和页面”，设置条目不列在侧边栏里。
		const stored = await b.evaluate<number>(
			`Object.keys(localStorage).filter((key)=>{const was=localStorage.getItem(key);const now=was.replace('"things":"none"','"things":"all"');localStorage.setItem(key,now);return was!==now}).length`,
		);
		assert.equal(stored, 1);
		await b.reload();
		await b.wait(
			`${q("[data-hooty-you]")}?.dataset.codingThingsSwitch==="content" && ${has("[data-coding-item-of=session]")}`,
		);
		assert.ok(!(await b.evaluate(has("[data-coding-things-label]"))));

		// 收起再展开，焦点跟着走，不会掉到页面开头。
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(
			`${has("[data-coding-rail-foot][data-compact]")} && ${q("[data-coding-rail-foot]")}.contains(document.activeElement)`,
		);
		await b.click("[data-coding-rail-foot] [data-coding-rail-collapse]");
		await b.wait(
			`${has("[data-hooty-rail-head]")} && ${q("[data-hooty-rail-head]")}.contains(document.activeElement)`,
		);

		// 上游整页的设置（⌘K 还会打开它）：每组一个圆角框，大标题由 Hooty 写。
		await page.open("/-/~settings");
		await b.wait(has("[data-things-account]"));
		assert.equal(await b.evaluate(css("[data-things-account]", "borderTopLeftRadius")), "16px");
		assert.notEqual(await b.evaluate(css("[data-things-head]", "content", "::before")), '""');
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("共用顶栏：会话名对准输入框，收起侧栏和改成长标题后仍留出拖动空间", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	const band = '[data-title-row="up"] [data-pane-solo="transcript"]';
	const title = `${band} [data-pane-title]`;
	const add = `${band} [data-pane-group-end]`;
	const checkTitle = async () => {
		const name = await b.box(title);
		const field = await b.box("[data-composer-field]");
		assert.ok(name.width > 0);
		assert.ok(Math.abs(name.x + name.width / 2 - (field.x + field.width / 2)) <= 1);
		const tab = await b.box(`${band} [role=tab]`);
		assert.ok(tab.x + tab.width < (await b.box(add)).x);
	};
	try {
		await page.open("/?app=pi.coding.app");
		const session = "[data-coding-item-of=session] [data-coding-row]";
		await b.wait(has(session));
		await b.click(session);
		await b.wait(`${has(title)} && ${has(add)} && ${has("[data-composer-field]")} && ${has("[data-coding-here]")}`);
		const bar = await b.box("[data-title-bar]");
		for (const selector of [title, add, "[data-coding-here]"]) {
			const box = await b.box(selector);
			assert.ok(Math.abs(box.y + box.height / 2 - (bar.y + bar.height / 2)) <= 1, selector);
		}
		await checkTitle();

		const workspace = await b.evaluate<WorkspaceId>(`${q("[data-coding-session]")}.dataset.codingSession`);
		const name = "很长的会话标题".repeat(20);
		await page.server.host.root(async (ctx) => {
			const store = await thingsStore(page.server.host, ctx);
			await store.renameWorkspace({ workspace, name }, ctx);
		}, context);
		await b.wait(`${q(title)}?.textContent === ${JSON.stringify(name)}`);
		await checkTitle();
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(has('[data-coding-title="session"]'));
		assert.equal((await b.box("[data-title-bar-slot=title] h1")).width, 0);
		// 侧栏顶部的占位块会继承侧栏背景，不能留下一小段标签栏底色或分隔线。
		const rail = "[data-coding-sidebar][data-collapsed]";
		assert.equal(await b.evaluate(css(rail, "backgroundImage")), "none");
		assert.equal(await b.evaluate(css(rail, "borderImageSource")), "none");
		await checkTitle();
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机：抽屉里有头像和设置，只有对话时不摆标签但还能加视图", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.click("[data-coding-rail-open]");
		await b.wait(
			`${has("[data-coding-drawer] [data-hooty-you]")} && ${has("[data-coding-drawer] [data-coding-pi-settings]")}`,
		);
		await b.escape();
		await b.type(`${START} [data-message]`, "hello");
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.wait(`${has("[data-coding-strip]")} && document.body.textContent.includes("hooty-answer")`);
		assert.equal(await b.evaluate(css("[data-coding-strip] > [role=tablist]", "display")), "none");
		assert.ok(await b.evaluate(`${q("[data-coding-add]")}.checkVisibility({visibilityProperty:true})`));
		assert.ok(
			await b.evaluate(`${q("[data-title-bar] [data-coding-here]")}.checkVisibility({visibilityProperty:true})`),
		);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
