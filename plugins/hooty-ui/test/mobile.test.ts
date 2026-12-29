import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import {
	BROWSER_SKIP,
	type Browser,
	callAnswer,
	DESKTOP,
	owner,
	PHONE,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	badgeText,
	historyStatus,
	matching,
	requestPlace,
	sessionDetail,
	sessionSubtitle,
	timeOptions,
} from "../mobile-list.ts";
import { css, has, open, q, START } from "./open.ts";

const HOME = "/?app=hooty.ui.mobile";
const SESSION = "[data-hooty-mobile-session]";
const FIELD = "[data-coding-session] [data-message]";

// 玻璃效果受宿主的辅助功能偏好影响。模拟媒体特性时要同时指定配色和透明度。
function transparency(browser: Browser, value: "no-preference" | "reduce", scheme: "light" | "dark") {
	return browser.call("Emulation.setEmulatedMedia", {
		features: [
			{ name: "prefers-color-scheme", value: scheme },
			{ name: "prefers-reduced-transparency", value },
		],
	});
}

it("iPhone 透出原生背景，降低透明度时关闭玻璃反光与模糊", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	const home = "[data-hooty-mobile]";
	const dock = `${home} nav`;
	const composer = "[data-composer-field]";
	const clear = "rgba(0, 0, 0, 0)";
	try {
		await transparency(b, "no-preference", "light");
		await page.open(HOME);
		await b.wait(has(SESSION));
		assert.notEqual(await b.evaluate(css(home, "backgroundColor")), clear);
		await b.evaluate("document.documentElement.setAttribute('data-hooty-iphone','')");
		assert.equal(await b.evaluate(css(home, "backgroundColor")), clear);
		assert.equal(await b.evaluate(css(home, "backgroundImage")), "none");
		await b.evaluate("document.documentElement.dataset.colorScheme = 'dark'");
		assert.notEqual(await b.evaluate(css(home, "backgroundColor")), clear);
		await b.evaluate("delete document.documentElement.dataset.colorScheme");
		assert.notEqual(await b.evaluate(css(dock, "backdropFilter")), "none");
		assert.notEqual(await b.evaluate(css(dock, "backgroundImage")), "none");
		assert.notEqual(await b.evaluate(css(`${dock} [aria-current]`, "backgroundImage")), "none");
		await transparency(b, "reduce", "dark");
		const dark = await b.evaluate(css(home, "backgroundColor"));
		assert.notEqual(dark, clear);
		assert.equal(await b.evaluate(css(dock, "backdropFilter")), "none");
		assert.equal(await b.evaluate(css(dock, "backgroundImage")), "none");
		assert.notEqual(
			await b.evaluate(css(dock, "backgroundColor")),
			await b.evaluate(css(`${dock} [aria-current]`, "backgroundColor")),
		);
		await b.click(SESSION);
		await b.wait(has(FIELD));
		assert.equal(await b.evaluate(css("[data-coding-session]", "backgroundColor")), dark);
		assert.equal(await b.evaluate(css('[data-transcript-scroller] + [aria-hidden="true"]', "display")), "none");
		assert.equal(await b.evaluate(css(composer, "backdropFilter")), "none");
		assert.equal(await b.evaluate(css(composer, "backgroundImage")), "none");
		await transparency(b, "no-preference", "dark");
		assert.equal(await b.evaluate(css("[data-coding-session]", "backgroundColor")), clear);
		assert.equal(await b.evaluate(css("[data-coding-session]", "backgroundImage")), "none");
		assert.notEqual(await b.evaluate(css(composer, "backgroundImage")), "none");
		assert.notEqual(await b.evaluate(css(composer, "backdropFilter")), "none");
		assert.notEqual(await b.evaluate(css(composer, "boxShadow")), "none");
		// 设置全屏抽屉保持不透明晨光底（不透出下层页面），分组列表用玻璃质感，降低透明度时一并退回纯实色。
		await b.back();
		await b.wait(has(home));
		await b.click("[data-hooty-mobile-tab=mobileMe]");
		await b.wait(has("[data-hooty-mobile-settings]"));
		await b.click("[data-hooty-mobile-settings]");
		await b.wait(has('[data-me="sheet"] [data-me-sections]'));
		assert.notEqual(await b.evaluate(css('[data-me="sheet"]', "backgroundColor")), clear);
		assert.notEqual(await b.evaluate(css('[data-me="sheet"]', "backgroundImage")), "none");
		assert.notEqual(await b.evaluate(css('[data-me="sheet"] [data-me-sections]', "backgroundImage")), "none");
		assert.notEqual(await b.evaluate(css('[data-me="sheet"] [data-me-sections]', "backdropFilter")), "none");
		await transparency(b, "reduce", "dark");
		assert.equal(await b.evaluate(css('[data-me="sheet"]', "backgroundColor")), dark);
		assert.equal(await b.evaluate(css('[data-me="sheet"]', "backgroundImage")), "none");
		assert.equal(await b.evaluate(css('[data-me="sheet"] [data-me-sections]', "backdropFilter")), "none");
		assert.equal(await b.evaluate(css('[data-me="sheet"] [data-me-sections]', "backgroundImage")), "none");
	} finally {
		await page.close(context);
	}
});

it("筛选保留服务端次序，空查询返回全部已加载会话", () => {
	const rows = [{ name: "第一个 Hooty" }, { name: "其他" }, { name: "HOOTY 周报" }];
	assert.equal(matching(rows, "  "), rows);
	assert.deepEqual(matching(rows, " hooty "), [rows[0], rows[2]]);
	assert.deepEqual(matching(rows, "不存在"), []);
});

it("收件箱项目路径只移除系统根节点", () => {
	assert.equal(requestPlace("Root › 项目 › 对话"), "项目 › 对话");
	assert.equal(requestPlace("我的 Root › 对话"), "我的 Root › 对话");
});

it("按主机记录区分处理结果，未结案的请求不标为已批准", () => {
	assert.equal(historyStatus(undefined), undefined);
	assert.equal(historyStatus("declined"), "mobileDeclined");
	assert.equal(historyStatus("resolved"), "mobileAnswered");
	assert.equal(historyStatus("expired"), "mobileExpired");
	assert.equal(historyStatus("closed"), "mobileClosed");
});

it("会话时间在手机本地午夜、跨年时切换格式", () => {
	const today = new Date(2026, 0, 2, 0, 1);
	assert.deepEqual(timeOptions(today, today), { hour: "2-digit", minute: "2-digit" });
	assert.deepEqual(timeOptions(new Date(2026, 0, 1, 23, 59), today), { month: "numeric", day: "numeric" });
	assert.deepEqual(timeOptions(new Date(2025, 11, 31), today), { year: "numeric", month: "numeric", day: "numeric" });
});

it("会话摘要能区分未回复、中止、失败与正在运行", () => {
	assert.equal(sessionDetail("idle", null), "mobileNew");
	assert.equal(sessionDetail("idle", { answeredAt: 0 }), "mobileNew");
	assert.equal(sessionDetail("idle", { answeredAt: 4 }), "mobileDone");
	assert.equal(sessionDetail("idle", { run: "stopped", answeredAt: 4 }), "mobileStopped");
	assert.equal(sessionDetail("working", { answeredAt: 4 }), "mobileWorking");
	assert.equal(sessionDetail("failed", null), "notifyFailed");
});

it("角标超过 99 显示 99+，项目会话副标题带项目名", () => {
	assert.equal(badgeText(1), "1");
	assert.equal(badgeText(99), "99");
	assert.equal(badgeText(100), "99+");
	assert.equal(sessionSubtitle(undefined, "已回复"), "已回复");
	assert.equal(sessionSubtitle("P", "已回复"), "P · 已回复");
});

for (const size of [PHONE, DESKTOP]) {
	it(
		`手机入口显示真实会话和项目，聊天返回后能搜索和新建 ${size === PHONE ? "（窄屏）" : "（宽屏）"}`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size, ["from mobile"]);
			const b = page.browser;
			try {
				await transparency(b, "no-preference", "light");
				await b.call("Page.addScriptToEvaluateOnNewDocument", {
					source:
						"document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('data-hooty-iphone',''))",
				});
				await page.open(HOME);
				await b.wait(has(SESSION));
				await b.reload();
				await b.wait(has(SESSION));
				assert.equal(
					await b.evaluate("document.querySelector('[data-hooty-mobile-session] strong').textContent"),
					"S",
				);
				assert.equal(await b.evaluate("document.querySelectorAll('[data-hooty-mobile-tab]').length"), 4);
				assert.ok(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"));
				await b.click("[data-hooty-mobile-tab=mobileWork]");
				await b.wait(has("[data-hooty-mobile-project]"));
				await b.click("[data-hooty-mobile-search]");
				await b.wait(has("[data-hooty-mobile-query]"));
				await b.type("[data-hooty-mobile-query]", "missing");
				await b.wait(`!${q("[data-hooty-mobile-project]")}`);
				await b.click("[data-hooty-mobile-search]");
				await b.wait(has("[data-hooty-mobile-project]"));
				await b.wait(has("[data-hooty-mobile-schedules]"));
				assert.notEqual(await b.evaluate(css("[data-hooty-mobile-schedules]", "backgroundImage")), "none");
				await b.click("[data-hooty-mobile-schedules]");
				await b.wait(has("[data-hooty-schedules-page]"));
				await b.back();
				await b.wait(has("[data-hooty-mobile-project]"));
				await b.click("[data-hooty-mobile-tab=mobileInbox]");
				await b.wait(has("[data-hooty-mobile-inbox]"));
				await b.click("[data-hooty-mobile-tab=mobileMe]");
				await b.wait(has("[data-hooty-mobile-person]"));
				await b.click("[data-hooty-mobile-section=models]");
				await b.wait(has("[data-me-shown=models]"));
				await b.back();
				await b.wait("document.querySelector('[data-me]') === null");
				await b.click("[data-hooty-mobile-tab=mobileSessions]");
				await b.wait(has(SESSION));
				await b.click("[data-hooty-mobile-search]");
				await b.wait(has("[data-hooty-mobile-query]"));
				await b.type("[data-hooty-mobile-query]", "missing");
				await b.wait(`!${q(SESSION)}`);
				await b.click("[data-hooty-mobile-search]");
				await b.wait(has(SESSION));
				await b.click(SESSION);
				await b.wait(has(FIELD));
				assert.ok(
					await b.evaluate(
						"parseFloat(getComputedStyle(document.querySelector('[data-message]')).fontSize) >= 16",
					),
				);
				await b.type(FIELD, "from phone");
				await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
				await b.wait("document.body.textContent.includes('from mobile')");
				await b.back();
				await b.wait(has(SESSION));
				await b.click("[data-hooty-mobile-new]");
				await b.wait(has(START));
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}

it("手机按项目筛选，归档后能在归档列表恢复同一个会话", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		await page.open(HOME);
		await b.wait(has(SESSION));
		const href = await b.evaluate(`${q(SESSION)}.href`);
		// 夹具里的 S 属于全局，切到项目时必须消失。
		await b.click("[data-hooty-filter=projects]");
		await b.wait(`!${q(SESSION)}`);
		await b.click("[data-hooty-filter=mobileAll]");
		await b.wait(has(SESSION));
		await b.click("[data-hooty-mobile-actions]");
		await b.wait(has("[data-hooty-mobile-sheet]"));
		await b.settled("[data-hooty-mobile-sheet]");
		await b.click("[data-hooty-mobile-rename]");
		await b.wait(has("[data-things-row-rename]"));
		await b.type("[data-things-row-rename]", "-改名");
		await b.enter();
		await b.wait(`${q(`${SESSION} strong`)}?.textContent === "S-改名"`);
		await b.click("[data-hooty-mobile-move=archive]");
		await b.wait(`!${q(SESSION)}`);
		await b.click("[data-hooty-filter=mobileArchive]");
		await b.wait(has("[data-hooty-mobile-archived]"));
		await b.click("[data-hooty-mobile-move=restore]");
		await b.wait(`!${q("[data-hooty-mobile-archived]")}`);
		await b.click("[data-hooty-filter=mobileAll]");
		await b.wait(has(SESSION));
		assert.equal(await b.evaluate(`${q(SESSION)}.href`), href);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it(
	"手机四栏交互：搜索清空与跨栏保留、Bot 独立目录、工作区返回、空收件箱与外观切换",
	{ skip: BROWSER_SKIP },
	async () => {
		const page = await open(PHONE);
		const b = page.browser;
		try {
			await page.open(HOME);
			await b.wait(has(SESSION));
			// 搜索自动聚焦，切去其他底栏再回来仍保留搜索词，一键清空恢复列表。
			await b.click("[data-hooty-mobile-search]");
			await b.wait(has("[data-hooty-mobile-query]"));
			await b.type("[data-hooty-mobile-query]", "missing");
			await b.wait(`!${q(SESSION)} && ${has("[data-hooty-mobile-clear]")}`);
			await b.click("[data-hooty-mobile-tab=mobileInbox]");
			await b.wait(has("[data-hooty-mobile-inbox-empty]"));
			// 无待办时可一键跳转已处理记录。
			await b.click("[data-hooty-mobile-inbox-empty] button");
			await b.wait(has('[data-hooty-mobile-history][aria-pressed="true"]'));
			await b.click("[data-hooty-mobile-tab=mobileSessions]");
			await b.wait(`${q("[data-hooty-mobile-query]")}?.value === "missing"`);
			await b.click("[data-hooty-mobile-clear]");
			await b.wait(has(SESSION));
			await b.click("[data-hooty-mobile-search]");
			// Bot 分段使用手机独立目录，不混入群聊列表。
			await b.click("[data-hooty-filter=mobileBots]");
			await b.wait(has('[data-bot-list="mobile"] [data-bot-chat=hooty]'));
			assert.equal(await b.evaluate(has("[data-hooty-mobile-rooms]")), false);
			assert.equal(await b.evaluate(has("[data-hooty-mobile-group]")), false);
			// 工作区进入快捷面板后可明确返回项目列表。
			await b.click("[data-hooty-mobile-tab=mobileWork]");
			await b.wait(has("[data-hooty-mobile-project]"));
			await b.click("[data-hooty-work=mobileFiles]");
			await b.wait(has("[data-hooty-work-back]"));
			await b.click("[data-hooty-work-back]");
			await b.wait(has("[data-hooty-mobile-project]"));
			// 我的页个人资料卡直达 profile 分区，外观切换即时生效且不撑宽页面。
			await b.click("[data-hooty-mobile-tab=mobileMe]");
			await b.wait(has("[data-hooty-mobile-theme]"));
			await b.click('[data-hooty-theme-choice="dark"]');
			await b.wait('document.documentElement.dataset.colorScheme === "dark"');
			await b.click('[data-hooty-theme-choice="system"]');
			await b.wait("document.documentElement.dataset.colorScheme === undefined");
			await b.click("[data-hooty-mobile-person]");
			await b.wait(has('[data-me-shown="profile"]'));
			assert.ok(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"));
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	},
);

it("手机从 Bot 目录进入主聊天，返回后建群并从群聊列表重新打开", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE, ["回答"]);
	const b = page.browser;
	try {
		await page.open(HOME);
		await b.click("[data-hooty-filter=mobileBots]");
		await b.wait(has("[data-bot-chat=hooty]:not(:disabled)"));
		await b.click("[data-bot-chat=hooty]");
		await b.wait(has(FIELD));
		await b.back();
		await b.click("[data-hooty-filter=mobileGroups]");
		await b.click("[data-hooty-mobile-group]");
		await b.type("[data-bot-room-name]", "门店周报讨论");
		await b.click("[data-bot-room-create]");
		await b.wait(has("[data-bot-room]"));
		await b.back();
		await b.wait(has("[data-room-open]"));
		await b.click("[data-room-open]");
		await b.wait(has("[data-bot-room]"));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("工作区打开原会话的文件、终端、改动和当前电脑的端口设置", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		const work = async () => {
			await page.open(HOME);
			await b.click("[data-hooty-mobile-tab=mobileWork]");
			await b.wait(has("[data-hooty-work=mobileFiles]"));
		};
		await work();
		await b.click("[data-hooty-work=mobileFiles]");
		await b.click("[data-hooty-mobile-open=mobileFiles]");
		await b.wait(has("[data-files-path]"));
		await work();
		await b.click("[data-hooty-work=mobileTools]");
		await b.click("[data-hooty-mobile-tools]");
		assert.ok(await b.evaluate(has('[data-hooty-mobile-part="pi.vcs.changes"]')));
		await b.click('[data-hooty-mobile-part="pi.terminals.pane"]');
		await b.wait(has("[data-terminals-pane]"));
		await work();
		await b.click("[data-hooty-work=mobileTools]");
		await b.click("[data-hooty-mobile-ports]");
		await b.wait(has("[data-ports-machine]"));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机项目成果按当前账号打开文稿、画板及清单小组件", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		const person = await owner(page.server, context);
		const examples = [
			[DocumentKind.name, "周报", {}, "[data-markdown-documents-view]"],
			[BoardKind.name, "门店画板", {}, "[data-canvas-bar]"],
			[
				WidgetKind.name,
				"跟进清单",
				{ html: "<label><input type=checkbox>复核周报</label>" },
				"[data-html-widgets-view]",
			],
		] as const;
		await page.server.host.root(async (ctx) => {
			const store = await thingsStore(page.server.host, ctx);
			for (const [kind, name, input] of examples) {
				await store.make(
					{ workspace: store.pi, kind, name, input, by: { kind: "person", person: person.person } },
					ctx,
				);
			}
		}, context);
		for (const [, name, , view] of examples) {
			await page.open(HOME);
			await b.click("[data-hooty-mobile-tab=mobileWork]");
			await b.click("[data-hooty-work=mobileResults]");
			await b.wait(has("[data-hooty-mobile-result]"));
			await b.click("[data-hooty-mobile-search]");
			await b.type("[data-hooty-mobile-query]", name);
			await b.wait("document.querySelectorAll('[data-hooty-mobile-result]').length===1");
			await b.click("[data-hooty-mobile-result]");
			await b.wait(has(view));
		}
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("从手机首页打开会话，停止进行中的任务", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE, [callAnswer("bash", { command: "sleep 30" }), "finished"]);
	const b = page.browser;
	try {
		await page.open(HOME);
		await b.wait(has(SESSION));
		await b.click(SESSION);
		await b.wait(has(FIELD));
		await b.type(FIELD, "start");
		const send = await b.box("[data-coding-session] [data-composer-send]");
		await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
		await b.wait(has("[data-composer-stop]:enabled"));
		const stop = await b.box("[data-composer-stop]:enabled");
		assert.ok(stop.x + stop.width <= send.x || send.x + send.width <= stop.x);
		await b.click("[data-composer-stop]:enabled");
		await b.wait(has("[data-composer-send]"));
		assert.ok(!(await b.evaluate("document.body.textContent.includes('finished')")));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机首页和收件箱同步待办，拒绝后不再显示", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE, [callAnswer("bash", { command: "rm unused-mobile-test.txt" }), "cancelled"]);
	const b = page.browser;
	try {
		await transparency(b, "no-preference", "light");
		await page.open(HOME);
		await b.wait(has(SESSION));
		await b.click(SESSION);
		await b.wait(has(FIELD));
		await b.type(FIELD, "request");
		await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
		await b.wait(has("[data-hooty-command]"));
		await b.back();
		await b.wait(has("[data-hooty-mobile-pending]"));
		assert.notEqual(await b.evaluate(css("[data-hooty-mobile-pending]", "backgroundImage")), "none");
		await b.click("[data-hooty-mobile-pending]");
		await b.wait(has("[data-hooty-mobile-approval] [data-hooty-command]"));
		assert.ok(await b.evaluate(has('[data-hooty-allow][data-semantic="negative"]')));
		assert.ok(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"));
		await b.click("button[data-hooty-refuse]");
		await b.wait("document.querySelector('[data-hooty-mobile-approval]') === null");
		await b.click("[data-hooty-mobile-history]");
		await b.wait(has("[data-hooty-mobile-request]"));
		await b.click("[data-hooty-mobile-request]");
		await b.wait(has("[data-hooty-command]"));
		assert.ok(!(await b.evaluate(has("[data-hooty-allow]"))));
		await b.back();
		await b.wait(has("[data-hooty-mobile-inbox]"));
		await b.click("[data-hooty-mobile-tab=mobileSessions]");
		await b.wait(has(SESSION));
		await b.click(SESSION);
		await b.wait("document.body.textContent.includes('cancelled')");
		await b.back();
		await b.wait(has(SESSION));
		assert.ok(!(await b.evaluate(has("[data-hooty-mobile-pending]"))));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
