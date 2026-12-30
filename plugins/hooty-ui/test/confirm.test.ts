// 确认卡片、“等你回话”、做完通知，在真实的临时服务和浏览器里走一遍。只认 data 标记，不认文字。
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	type SessionId,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	PHONE,
	targetPath,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

type Page = Awaited<ReturnType<typeof open>>;

const COMMAND = "[data-hooty-command]";
const NOTIFY = "[data-hooty-notify]";
const NUDGE = "[data-hooty-nudge]";

/** 换掉浏览器的通知，发了什么都记下来；`watching` 是人是不是正看着这个页面。 */
const FAKE = `(() => {
	window.notes = [];
	window.watching = false;
	document.hasFocus = () => window.watching;
	window.Notification = class {
		static permission = "default";
		static async requestPermission() { return (this.permission = "granted"); }
		constructor(title, { body, tag }) { window.notes.push({ title, body, tag, click: () => this.onclick() }); }
		close() {}
	};
	window.dispatchEvent(new Event("storage"));
})()`;
const notes = (page: Page) =>
	page.browser.evaluate<readonly { title: string; body: string; tag: string }[]>(
		"window.notes.map(({title,body,tag})=>({title,body,tag}))",
	);

const sessionOf = (page: Page) =>
	page.server.host.root(async (ctx) => {
		const things = await thingsStore(page.server.host, ctx);
		const rows = await things.children(things.pi, ctx);
		return rows.find((row) => row.kind === SessionWorkspace.name)?.workspace as WorkspaceId & SessionId;
	}, context);

const addressOf = (page: Page, session: WorkspaceId) =>
	page.server.host.root(async (ctx) => {
		const { pi } = await thingsStore(page.server.host, ctx);
		return targetPath([pi, session], { kind: "workspace", workspace: session });
	}, context);

/** 不经过页面，直接以主人的身份给会话发一句。 */
async function say(page: Page, session: WorkspaceId & SessionId): Promise<void> {
	await (await page.server.client(page.as, context)).root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
		const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: main }), "send")!;
		await feed.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	}, context);
}

/** 点确认卡片上的按钮。卡片刚出来的零点几秒里，对话还会跳一下，点早了会落空，等它半秒不动再点。 */
async function decide(page: Page, button: string): Promise<void> {
	await page.browser.wait(has(button));
	await page.browser.evaluate(`(async () => {
		for (let since = performance.now(), before; performance.now() - since < 500; ) {
			await new Promise(requestAnimationFrame);
			const now = ${q(button)}?.getBoundingClientRect().top;
			if (now !== before) since = performance.now();
			before = now;
		}
	})()`);
	await page.browser.click(button);
}

it("电脑：通知打开先试发一条，做完了提醒，正看着就不提醒", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["one", "two"]);
	const b = page.browser;
	try {
		const session = await sessionOf(page);
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/preferences");
		await b.wait(`${has(NOTIFY)} && ${has("[data-hooty-ask-before=risky]")}`);
		await b.evaluate(FAKE);
		await b.wait(has("[data-hooty-notify=ask]"));
		await b.click(NOTIFY);
		await b.wait(`${has("[data-hooty-notify=on]")} && window.notes.length===1`);
		await b.escape();
		await b.wait(`!${has("[data-me]")}`);

		await say(page, session);
		await b.wait("window.notes.length===2");
		const [, done] = await notes(page);
		assert.equal(done?.title, "S");
		assert.match(done?.tag ?? "", new RegExp(`^hooty-${session}-done-`));

		// 点通知直接到那个会话。
		await b.evaluate("window.watching=true, window.notes[1].click()");
		await b.wait(has(`[data-coding-session="${session}"]`));
		await say(page, session);
		await b.wait(`document.body.textContent.includes("two")`);
		await new Promise((done) => setTimeout(done, 600));
		assert.equal((await notes(page)).length, 2);

		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：删文件先问，列表上看得出在等，允许后才删", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, [callAnswer("bash", { command: "rm a.txt && echo gone" }), "Done."]);
	const b = page.browser;
	try {
		const session = await sessionOf(page);
		await page.open("/");
		await b.wait(has(START));
		await b.evaluate(FAKE);
		await b.evaluate(`localStorage.setItem("hooty.notify","on"), Notification.permission="granted"`);
		await b.evaluate(`window.dispatchEvent(new Event("storage"))`);
		// 打开的那一刻先记下已经在等的，之后新来的才提醒；等它记完。
		await new Promise((done) => setTimeout(done, 800));
		await say(page, session);

		// 没看着：列表上换成“等你回话”，也发一条通知，点它直接到会话。
		const waiting = "[data-coding-item-of=session] [data-hooty-waiting]";
		await b.wait(`${has(waiting)} && window.notes.length===1`);
		const [asked] = await notes(page);
		assert.equal(asked?.title, "S");
		assert.match(asked?.body ?? "", /rm a\.txt/);
		await b.evaluate("window.notes[0].click()");
		await b.wait(`${has(COMMAND)} && ${q(COMMAND)}.textContent.includes("rm a.txt && echo gone")`);

		// 右边那个是“允许”。答完命令还在，标记回到平常。
		await decide(page, "button[data-hooty-allow]:not([data-disabled])");
		await b.wait(`document.body.textContent.includes("Done.")`);
		await b.wait(`!${has(waiting)} && ${has(COMMAND)} && !${has("button[data-hooty-allow]")}`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机：确认卡片不撑宽页面，长命令整条都在；不允许就不跑", { skip: BROWSER_SKIP }, async () => {
	const long = `rm -rf ${Array.from({ length: 60 }, (_, index) => `some/very/long/folder-name-${index}`).join(" ")}`;
	const page = await open(PHONE, [callAnswer("bash", { command: long }), "Done."]);
	const b = page.browser;
	try {
		const session = await sessionOf(page);
		await say(page, session);
		await page.open(await addressOf(page, session));
		await b.wait(`${has(COMMAND)} && ${q(COMMAND)}.textContent.includes("folder-name-59")`);
		assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
		assert.ok(await b.evaluate(`${q(COMMAND)}.scrollHeight>${q(COMMAND)}.clientHeight`), "放不下就在框里滚动");
		await decide(page, "button[data-hooty-refuse]");
		await b.wait(`document.body.textContent.includes("Done.") && !${has("button[data-hooty-refuse]")}`);

		// 设置里那一行说明再长，右边选中的那档也要写全。
		const picked = "[data-hooty-ask-before] > :last-child > span";
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/preferences");
		await b.wait(has(picked));
		assert.ok(await b.evaluate(`${q(picked)}.scrollWidth<=${q(picked)}.clientWidth`));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：AI 干活时才问要不要通知，说了不用就不再出现", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, [callAnswer("bash", { command: "sleep 3" }), "Done."]);
	const b = page.browser;
	const visible = `${has(NUDGE)} && ${q(NUDGE)}.checkVisibility()`;
	try {
		const session = await sessionOf(page);
		await page.open(await addressOf(page, session));
		await b.wait(has("[data-composer]"));
		await b.evaluate(FAKE);
		await b.wait(has(NUDGE));
		assert.ok(!(await b.evaluate(visible)), "没在做的时候不出现");
		await say(page, session);
		await b.wait(visible);
		await b.click(`${NUDGE} button:last-of-type`);
		await b.wait(`!${has(NUDGE)}`);
		assert.equal(await b.evaluate(`localStorage.getItem("hooty.notify")`), "off");
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

for (const viewport of [DESKTOP, PHONE]) {
	it(
		`${viewport === DESKTOP ? "电脑" : "手机"}：菜单只列两种模式并勾选生效项，首条消息和刷新后沿用选择`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(viewport, [callAnswer("bash", { command: "rm -rf build" }), "Done."]);
			const b = page.browser;
			const mode = "[data-hooty-mode]";
			const choose = async (current: string, value: string) => {
				await b.click(mode);
				await b.wait(has("[data-hooty-mode-menu]"));
				assert.equal(await b.evaluate('document.querySelectorAll("[data-hooty-pick]").length'), 2);
				assert.ok(!(await b.evaluate(has("[data-hooty-pick=inherit]"))));
				assert.ok(await b.evaluate(has(`[data-hooty-pick="${current}"][aria-checked=true]`)));
				assert.ok(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"));
				await b.click(`[data-hooty-pick="${value}"]`);
				await b.wait(`!${has("[data-hooty-mode-menu]")} && ${has(`[data-hooty-choice="${value}"]`)}`);
			};
			try {
				await page.open("/");
				await b.wait(has(`${START} [data-hooty-mode=risky][data-hooty-choice=inherit]`));
				await choose("risky", "off");
				await choose("off", "risky");
				await b.type(`${START} [data-message]`, "hello");
				await b.click(`${START} [data-composer-send]:not([data-disabled])`);
				await b.wait(`${has(COMMAND)} && ${has("[data-coding-session] [data-hooty-mode=risky]")}`);
				await decide(page, "button[data-hooty-refuse]");
				await b.wait('document.body.textContent.includes("Done.")');
				await b.reload();
				await b.wait(has("[data-hooty-mode=risky][data-hooty-choice=risky]"));
				await choose("risky", "off");
				await b.wait(has("[data-hooty-mode=off][data-hooty-choice=off]"));
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}
