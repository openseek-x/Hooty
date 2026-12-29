// 用整页验证侧栏各形态下的入口、悬停时主区域的位置，以及定时任务的创建、启停、查看记录和删除。
import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, epochOf, PI_WORKSPACE, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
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
		`[...document.querySelectorAll("[data-coding-rail] a")].filter(a=>a.href===${href} && a.checkVisibility({visibilityProperty:true, opacityProperty:true})).length`,
	);
	assert.equal(visible, 1, "侧栏只显示一个定时任务入口");
}

it("电脑：收起后日历仍可直接打开定时任务", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(`a${ENTRY}`));
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(has("[data-coding-sidebar][data-collapsed]"));
		await checkSingleEntry(b);
		const icon = await b.box(`${ENTRY} svg`);
		const x = icon.x + icon.width / 2;
		const y = icon.y + icon.height / 2;
		await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
		await b.wait(has("[data-coding-sidebar]:hover"));
		assert.ok(await b.evaluate(`${q(ENTRY)}.contains(document.elementFromPoint(${x}, ${y}))`), "悬停后仍点中日历");
		for (const type of ["mousePressed", "mouseReleased"]) {
			await b.call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
		}
		await b.wait(has(PAGE));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：悬停窄栏空白处浮出完整侧栏，移到列表时保持，移出收回且不挤动主区域", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	const sidebar = "[data-coding-sidebar]";
	const row = "[data-coding-item-of=session] [data-coding-row]";
	const visible = `${q(row)}.checkVisibility({visibilityProperty:true, opacityProperty:true})`;
	const move = (x: number, y: number) => b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
	try {
		await page.open("/");
		await b.wait(`${has(row)} && ${has(START)}`);
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(has(`${sidebar}[data-collapsed]`));
		const compact = await b.box(sidebar);
		const main = await b.box("[data-coding-app] > main");
		assert.equal(await b.evaluate(visible), false);
		await move(compact.width / 2, compact.height / 2);
		await b.wait(has(`${sidebar}:hover`));
		assert.equal(await b.evaluate(visible), true, "悬停窄栏时显示会话列表");
		await checkSingleEntry(b);
		const session = await b.box(row);
		await move(session.x + session.width / 2, session.y + session.height / 2);
		assert.ok(await b.evaluate(has(`${row}:hover`)));
		assert.deepEqual(await b.box("[data-coding-app] > main"), main);
		await move(DESKTOP.width - 1, compact.height / 2);
		await b.wait(`${q(`${sidebar}:hover`)} === null`);
		assert.equal(await b.evaluate(visible), false, "移出后收回");
		assert.deepEqual(await b.box(sidebar), compact);

		// 预览中主动展开，移出后仍保持展开。
		await move(1, compact.height / 2);
		await b.wait(visible);
		await b.click("[data-coding-rail-foot] [data-coding-rail-collapse]");
		await b.wait(has("[data-coding-splitter]"));
		await move(DESKTOP.width - 1, compact.height / 2);
		assert.equal(await b.evaluate(visible), true);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：矮窗口里滚动悬浮侧栏，列表不会挡住定时任务", { skip: BROWSER_SKIP }, async () => {
	const page = await open({ ...DESKTOP, height: 290 });
	const b = page.browser;
	const scroll = q("[data-coding-rail-scroll]");
	try {
		await page.open("/");
		await b.wait(`${has("a[data-hooty-schedules]")} && ${has("[data-coding-item-of=session]")}`);
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(has("[data-coding-sidebar][data-collapsed]"));
		await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 100 });
		await b.wait(has("[data-coding-sidebar]:hover"));
		const actions = await b.box("[data-coding-rail-actions]");
		assert.ok((await b.box("[data-coding-rail-scroll]")).height > actions.height, "导航下面留有列表空间");
		await b.evaluate(`${scroll}.scrollTop = ${scroll}.scrollHeight`);
		assert.ok((await b.evaluate<number>(`${scroll}.scrollTop`)) > 0);
		await b.settled(ENTRY);
		await b.click(ENTRY);
		await b.wait(has(PAGE));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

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

for (const viewport of [DESKTOP, PHONE]) {
	it(
		`${viewport === PHONE ? "手机" : "桌面"}：仅有项目编辑权限时能从侧栏新建共享任务，不能选全局`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await openPage(
				{
					viewport,
					colorScheme: viewport === PHONE ? "dark" : "light",
					plugins: [join(import.meta.dirname, "..")],
					as: async (server, ctx) => {
						const by = await owner(server, ctx);
						const store = await thingsStore(server.host, ctx);
						const workspace = await store.makeWorkspace(
							{
								kind: Project.name,
								workspace: store.pi,
								name: "Project A",
								input: { folder: server.home },
								by: { kind: "person", person: by.person },
							},
							ctx,
						);
						return person(server, { name: "Editor", in: [workspace] }, ctx);
					},
				},
				context,
			);
			const b = page.browser;
			try {
				await page.open("/");
				if (viewport === PHONE) await b.click("[data-coding-rail-open]");
				await b.click("a[data-hooty-schedules]");
				await b.click("[data-hooty-schedule-new]");
				const place = "[data-hooty-schedule-field=place]";
				const share = "[data-hooty-schedule-field=shared]";
				await b.wait(has(share));
				assert.deepEqual(await b.evaluate(`Array.from(${q(place)}.options,o=>o.text)`), ["Project A"]);
				assert.equal(await b.evaluate(`${q(share)}.getAttribute("aria-checked")`), "false");
				await b.type(NAME, "项目日报");
				await b.type(PROMPT, "汇总今天的进展");
				await b.click(share);
				await b.click("[data-hooty-schedule-field=enabled]");
				await b.click("[data-hooty-schedule-submit]");
				await b.wait(has(CARD));
				await b.click("[data-hooty-schedule-edit]");
				await b.wait(has(place));
				assert.equal(await b.evaluate(`${q(place)}.disabled`), true);
				assert.deepEqual(b.errors, []);
				assert.deepEqual(page.server.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}

for (const viewport of [DESKTOP, PHONE]) {
	it(
		`${viewport === PHONE ? "手机" : "桌面"}：管理员能查看共享提示词、停用和确认删除，不能编辑或代发`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(viewport);
			const b = page.browser;
			try {
				const { pi } = await thingsStore(page.server.host, context);
				const author = await person(page.server, { name: "Editor", in: [pi] }, context);
				const longText = "weekly-report-".repeat(45);
				await (await page.server.client(author, context)).root(async (ctx) => {
					const tasks = await ctx.get(Schedules, {});
					const fields = {
						name: "项目日报",
						prompt: longText,
						place: PI_WORKSPACE,
						mode: "new",
						cron: "0 8 * * 1",
						timezone: "UTC",
						enabled: true,
					} as const;
					await tasks.create({ ...fields, shared: true }, ctx);
					await tasks.create({ ...fields, name: "个人提醒", prompt: "仅限个人" }, ctx);
				}, context);
				await page.open("/");
				await b.wait(has(START));
				if (viewport === PHONE) await b.click("[data-coding-rail-open]");
				await b.click(ENTRY);
				const shared = "[data-hooty-team-task]";
				const pause = "[data-hooty-team-pause]";
				await b.click(`${shared} summary`);
				await b.wait(has(`${shared} details[open]`));
				assert.equal(await b.evaluate(`${q(`${shared} details p`)}.textContent`), longText);
				assert.ok(await b.evaluate(`${q(PAGE)}.scrollWidth <= ${q(PAGE)}.clientWidth`));
				assert.equal(await b.evaluate(`${q(PAGE)}.textContent.includes("仅限个人")`), false);
				assert.equal(
					await b.evaluate(
						has("[data-hooty-schedule-edit],[data-hooty-schedule-run],[data-hooty-schedule-history]"),
					),
					false,
				);
				await b.click(`${shared} summary`);
				await b.click(pause);
				await b.wait(`!${has(pause)}`);
				await b.click("[data-hooty-team-delete]");
				await b.click("[data-things-confirm-go]");
				await b.wait(`!${has(shared)} && !${has("[data-things-confirm-go]")}`);
				assert.deepEqual(b.errors, []);
				assert.deepEqual(page.server.errors, []);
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
