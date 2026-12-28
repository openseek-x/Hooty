// 定时任务的页面：侧边栏“新会话”下面有入口；点开画在编码应用的主区域里（左侧边栏保留），能新建（用简单的频率选项）、启停、看运行记录和删除。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, epochOf, PI_WORKSPACE, until } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, type Browser, DESKTOP, PHONE, within } from "@earendil-works/pi-roam/v1/testing";
import { Schedules } from "../schedule.ts";
import { ScheduleStore } from "../schedule-server.ts";
import { has, open, q, START } from "./open.ts";

const ENTRY = "[data-hooty-schedules]";
const PAGE = "[data-hooty-schedules-page]";
const CARD = "[data-hooty-schedule]";
const NAME = "[data-hooty-schedule-field=name]";
const PROMPT = "[data-hooty-schedule-field=prompt]";
const FREQUENCY = "[data-hooty-schedule-field=frequency]";
const WEEKDAY = "[data-hooty-schedule-field=weekday]";
const HOUR = "[data-hooty-schedule-field=hour]";
const MINUTE = "[data-hooty-schedule-field=minute]";
const CRON = "[data-hooty-schedule-field=cron]";

/** 等自动生成的内容行也挂载后，按链接核对侧栏中只有一个可见入口。 */
async function checkSingleEntry(b: Browser): Promise<void> {
	const href = `${q(`a${ENTRY}`)}?.href`;
	await b.wait(
		`[...document.querySelectorAll("[data-coding-places] a[data-coding-thing]")].some(a=>a.href===${href})`,
	);
	const visible = await b.evaluate<number>(
		`[...document.querySelectorAll("[data-coding-rail] a")].filter(a=>a.href===${href} && a.checkVisibility()).length`,
	);
	assert.equal(visible, 1, "侧栏只显示一个定时任务入口");
}

/** 把下拉框选成 `value`，和点选一样发出 change 事件。 */
function choose(b: Browser, selector: string, value: string): Promise<void> {
	return b.evaluate(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)});` +
			` if (e === null) throw new Error("missing " + ${JSON.stringify(selector)});` +
			` e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("change", { bubbles: true })); })()`,
	);
}

it("电脑：从侧边栏进入主区域，新建、启停、看记录和删除", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(`${has(START)} && ${has(ENTRY)}`);
		await checkSingleEntry(b);

		// 入口在“新会话”下面（标志在 DOM 里挨着，靠样式排到最上）。
		const order = await b.evaluate<string[]>(
			`[...document.querySelectorAll("[data-coding-rail-actions] > *")].map((e)=> e.hasAttribute("data-coding-new") ? "new" : e.hasAttribute("data-hooty-schedules") ? "schedules" : "other")`,
		);
		assert.ok(order.indexOf("new") < order.indexOf("schedules"), `侧边栏入口的顺序：${order.join(", ")}`);

		// 点开画在编码应用的主区域里（不是弹窗），地址指向 Pi 里的定时任务事物，左侧边栏还在。
		await b.click(ENTRY);
		await b.wait(
			`${has(PAGE)} && !${has("[role=dialog]")} && location.search.includes("app=pi.coding.app") && location.pathname.includes("/t/") && ${has("[data-coding-sidebar]")} && ${has(ENTRY)}`,
		);

		// 新建：默认是每天 09:00；改成每周三 09:00。
		await b.click("[data-hooty-schedule-new]");
		await b.wait(`${has("[data-hooty-schedule-form]")} && location.pathname.includes("new")`);
		assert.equal(await b.evaluate(`${q(FREQUENCY)}?.value`), "daily");
		assert.equal(await b.evaluate(`${q(HOUR)}?.value`), "9");
		assert.equal(await b.evaluate(`${q(MINUTE)}?.value`), "0");
		assert.ok(!(await b.evaluate(has(CRON))));
		await choose(b, FREQUENCY, "weekly");
		await b.wait(has(WEEKDAY));
		await choose(b, WEEKDAY, "3");
		// 频率下面一句话说清楚选的是什么。
		assert.notEqual(await b.evaluate<string>(`${q("[data-hooty-schedule-preview]")}?.textContent ?? ""`), "");
		// 换成“自定义”才出现 cron 输入框，里面的 cron 和刚才选的一样。
		await choose(b, FREQUENCY, "custom");
		await b.wait(has(CRON));
		assert.equal(await b.evaluate(`${q(CRON)}?.value`), "0 9 * * 3");
		await choose(b, FREQUENCY, "weekly");
		await b.wait(`${has(WEEKDAY)} && !${has(CRON)}`);
		await choose(b, WEEKDAY, "3");
		await b.type(NAME, "每周周报");
		await b.type(PROMPT, "写本周的周报");
		await b.click("[data-hooty-schedule-submit]");
		await b.wait(`${has(CARD)} && !${has("[data-hooty-schedule-form]")}`);
		const card = await b.evaluate<string>(`${q(CARD)}.textContent ?? ""`);
		assert.ok(card.includes("每周周报"));
		assert.ok((await b.evaluate<string>(`${q("[data-hooty-schedule-freq]")}?.textContent ?? ""`)).includes("09:00"));
		assert.notEqual(await b.evaluate<string>(`${q("[data-hooty-schedule-next]")}?.textContent ?? ""`), "");

		// 停用再启用。
		assert.equal(await b.evaluate(`${q("[data-hooty-schedule-toggle]")}?.getAttribute("aria-checked")`), "true");
		await b.click("[data-hooty-schedule-toggle]");
		await b.wait(`${q("[data-hooty-schedule-toggle]")}?.getAttribute("aria-checked")==="false"`);
		await b.click("[data-hooty-schedule-toggle]");
		await b.wait(`${q("[data-hooty-schedule-toggle]")}?.getAttribute("aria-checked")==="true"`);

		// 修改：频率从列表里读回来还是“每周三 09:00”。
		await b.click("[data-hooty-schedule-edit]");
		await b.wait(has("[data-hooty-schedule-form]"));
		assert.equal(await b.evaluate(`${q(FREQUENCY)}?.value`), "weekly");
		assert.equal(await b.evaluate(`${q(WEEKDAY)}?.value`), "3");
		await b.click("[data-hooty-schedule-cancel]");
		await b.wait(has(CARD));

		// 页面打开后，服务端新增记录和写回最终状态都要直接可见。
		await b.click("[data-hooty-schedule-history]");
		await b.wait(`${has("[data-hooty-schedule-runs]")} && !${has(CARD)}`);
		assert.ok(!(await b.evaluate(has("[data-hooty-schedule-run]"))));
		const id = await b.evaluate<string>(`${q("[data-hooty-schedule-runs]")}.dataset.hootyScheduleRuns`);
		await page.server.host.root(async (ctx) => {
			const store = await ctx.get(ScheduleStore, {});
			const at = epochNow();
			const claimed = await store.claim(
				{ id, owner: page.as.person, scheduledFor: at, startedAt: at, status: "fired" },
				ctx,
			);
			assert.ok(claimed);
			const { task } = claimed;
			await b.wait(has("[data-hooty-schedule-run=fired]"));
			await store.settle(
				{
					id,
					scheduledFor: at,
					status: "failed",
					error: "history-update",
					session: task.session,
					place: task.place,
					mode: task.mode,
				},
				ctx,
			);
			await b.wait(`${q("[data-hooty-schedule-run=failed]")}?.textContent.includes("history-update")`);
		}, context);
		await b.click("[data-hooty-schedule-back]");
		await b.wait(has(CARD));

		// 删除前确认；确认后列表空了。
		await b.click("[data-hooty-schedule-delete]");
		await b.wait(has("[data-hooty-schedule-confirm] [data-things-confirm-go]"));
		await b.click("[data-hooty-schedule-confirm] [data-things-confirm-go]");
		await b.wait(`!${has(CARD)} && !${has("[data-hooty-schedule-confirm]")}`);

		// 侧边栏顶上的标志回到新会话。
		await b.click("[data-coding-pi-mark]");
		await b.wait(`!${has(PAGE)} && ${has(START)}`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

for (const viewport of [DESKTOP, PHONE]) {
	it(
		`${viewport === PHONE ? "手机" : "电脑"}：编辑期间另一端更改提示词并停用，保存名称不会覆盖它`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(viewport);
			const b = page.browser;
			try {
				const other = await page.server.client(page.as, context);
				await other.root(async (ctx) => {
					const tasks = await ctx.get(Schedules, {});
					await tasks.create(
						{
							name: "周报",
							prompt: "旧内容",
							place: PI_WORKSPACE,
							mode: "new",
							cron: "0 8 * * 1",
							timezone: "UTC",
							enabled: true,
						},
						ctx,
					);
					const list = await until(tasks.list, (value) => value.rows.length === 1, within("the task", ctx));
					const id = list.rows[0]!.id;
					await page.open("/");
					await b.wait(has(START));
					if (viewport === PHONE) await b.click("[data-coding-rail-open]");
					await b.click(ENTRY);
					await b.click("[data-hooty-schedule-edit]");
					await b.wait(`${q(PROMPT)}?.value==="旧内容"`);
					const prompt = "新版提示词".repeat(200);
					await tasks.update({ id, fields: { enabled: false, prompt } }, ctx);
					await b.type(NAME, "新");
					await b.click("[data-hooty-schedule-submit]");
					await b.wait(`${q(CARD)}?.querySelector("h3")?.textContent.includes("新")`);
					assert.equal(
						await b.evaluate(`${q("[data-hooty-schedule-toggle]")}.getAttribute("aria-checked")`),
						"false",
					);
					assert.equal(await b.evaluate(`${q(CARD)}.querySelector("p").textContent`), prompt);
					assert.deepEqual(b.errors, []);
				}, context);
			} finally {
				await page.close(context);
			}
		},
	);
}

it("手机：按需展开更早的运行记录，到末尾后不再显示按钮", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		await page.server.host.root(async (ctx) => {
			const store = await ctx.get(ScheduleStore, {});
			const owner = page.as.person;
			const id = "phone-history";
			const now = epochNow();
			const input = {
				name: "周报",
				prompt: "本周进展",
				place: PI_WORKSPACE,
				mode: "new",
				cron: "0 8 * * 1",
				timezone: "UTC",
				enabled: false,
			} as const;
			await store.create({ id, owner, input, nextRunAt: epochOf(0) }, ctx);
			for (let index = 0; index < 21; index++) {
				const at = epochOf(now - index);
				await store.claim({ id, owner, scheduledFor: at, startedAt: at, status: "missed" }, ctx);
			}
		}, context);
		await page.open("/");
		await b.wait(has(START));
		await b.click("[data-coding-rail-open]");
		await b.click(ENTRY);
		await b.click("[data-hooty-schedule-history]");
		const more = "[data-hooty-schedule-more]";
		const count = "document.querySelectorAll('[data-hooty-schedule-run]').length";
		await b.wait(has(more));
		assert.equal(await b.evaluate(count), 20);
		await b.click(more);
		await b.wait(`${count} === 21`);
		assert.ok(!(await b.evaluate(has(more))));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机：抽屉里也有入口，点开是定时任务页面，返回回到新会话", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.click("[data-coding-rail-open]");
		await b.wait(`${has("[data-coding-drawer]")} && ${has(`${"[data-coding-drawer]"} ${ENTRY}`)}`);
		await checkSingleEntry(b);
		await b.click(`${"[data-coding-drawer]"} ${ENTRY}`);
		await b.wait(`${has(PAGE)} && !${has("[role=dialog]")}`);
		await b.back();
		await b.wait(`${has(START)} && !${has(PAGE)}`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
