// 弹窗里的设置，在真实的临时服务和浏览器里走一遍。只认 data 标记，不认文字。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { InstructionsKind, SkillsKind, TemplatesKind } from "@earendil-works/pi-roam/v1/prompt";
import { BROWSER_SKIP, DESKTOP, PHONE, type TestThings, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

type Page = Awaited<ReturnType<typeof open>>;

/** 在服务端直接读写条目。 */
const store = <T>(page: Page, run: (things: TestThings, ctx: typeof context) => Promise<T>) =>
	page.server.host.root(async (ctx) => run(await thingsStore(page.server.host, ctx), ctx), context);

/** 一个位置里某一类条目的 id。 */
const idsIn = (page: Page, workspace: WorkspaceId, kind: string) =>
	store(page, async (things, ctx) =>
		(await things.placesIn(workspace, ctx)).filter((row) => row.kind === kind).map((row) => row.thing as ThingId),
	);

const section = (name: string) => `[data-me-section=${name}]`;
const shown = (name: string) => `[data-me-shown=${name}]`;
const NOTE = "[data-hooty-note]";
const BACK = "[data-hooty-settings-back]";
/** 项目“⋯”菜单里的“设置”。 */
const MENU_SETTINGS = "[data-coding-action='pi.coding.settings']";
const value = (selector: string) => `${q(selector)}?.value`;

it("另一端删除正在编辑的第一份说明后，未保存的文字不能落到下一份", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		const things = await thingsStore(page.server.host, context);
		const workspace = things.pi;
		const by = { kind: "person", person: page.as.person } as const;
		const make = (text: string) =>
			things.make({ kind: InstructionsKind.name, workspace, by, name: text, input: { text } }, context);
		const first = await make("第一份");
		const second = await make("第二份");
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/instructions");
		const original = `[data-hooty-note="${first}"]`;
		const remaining = `[data-hooty-note="${second}"]`;
		await b.wait(`${has(original)} && ${has(remaining)}`);
		await b.type(original, "编辑中的文字");
		await things.remove({ workspace, thing: first }, context);
		await b.wait(`!${has(original)} && ${has(remaining)}`);
		assert.equal(await b.evaluate(value(remaining)), "第二份");
		await b.escape();
		await b.wait(`!${has("[data-me]")}`);
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/instructions");
		await b.wait(has(remaining));
		assert.equal(await b.evaluate(value(remaining)), "第二份");
		assert.deepEqual(await idsIn(page, workspace, InstructionsKind.name), [second]);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：齿轮打开弹窗，各栏都在，说明写了就存、只有一份", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	const pi = await store(page, async (things) => things.pi);
	try {
		await page.open("/");
		await b.wait(`${has(START)} && ${has("[data-coding-pi-settings]")}`);
		await b.click("[data-coding-pi-settings]");
		await b.wait(`${has(shown("models"))} && ${has("[data-providers-model-trigger]")}`);

		// 上游自己的栏目还在，Hooty 的排在它们和“登录与安全”之间。
		assert.deepEqual(
			await b.evaluate(`[...document.querySelectorAll("[data-me-section]")].map((e)=>e.dataset.meSection)`),
			[
				"profile",
				"preferences",
				"keys",
				"models",
				"bots",
				"instructions",
				"skills",
				"prompts",
				"external-tools",
				"projects",
				"cloud",
				"advanced",
				"another-device",
				"sign-ins",
			],
		);

		// Ultra 暂不开放，普通 Google 和 Vertex 仍可添加。
		// 已有的服务画出来会把“添加”往下推，等它出来再点，不然会点空。
		await b.wait(has(`${shown("models")} [data-hooty-thing]`));
		await b.click(`${shown("models")} [data-hooty-add]`);
		await b.wait(has('[data-things-make="pi.providers.google"]'));
		assert.ok(await b.evaluate(has('[data-things-make="pi.providers.google-vertex"]')));
		assert.equal(await b.evaluate(has('[data-things-make="pi.providers.google-ai-ultra"]')), false);
		await b.escape();
		await b.wait(`!${has("[data-things-add-thing]")}`);

		// 模型服务在原地点开，返回还在“模型”。
		await b.click(`${shown("models")} [data-hooty-thing]`);
		await b.wait(`${has(BACK)} && ${q(BACK)}===document.activeElement && ${has("[data-things-thing-settings]")}`);
		assert.ok(await b.evaluate(has(shown("models"))));
		await b.click(BACK);
		await b.wait(`${has(`${shown("models")} [data-hooty-things]`)} && !${has(BACK)}`);

		// 只打开看看，不会留下空的说明。
		await b.click(section("instructions"));
		await b.wait(has(NOTE));
		assert.deepEqual(await idsIn(page, pi, InstructionsKind.name), []);

		// 写完马上换栏目也不丢；接着写，还是同一份。
		await b.type(NOTE, "先说结论");
		await b.click(section("skills"));
		await b.wait(`${has(shown("skills"))} && !${has(NOTE)}`);
		await b.click(section("instructions"));
		await b.wait(`${value(NOTE)}==="先说结论"`);
		await b.evaluate(`${q(NOTE)}.setSelectionRange(99,99)`);
		await b.type(NOTE, "，用中文");
		await b.wait(`${q(NOTE)}.dataset.hootyNote!==""`);
		const full = await b.evaluate<string>(value(NOTE));
		assert.equal(full.length, "先说结论，用中文".length);
		// 停笔后存好，关掉再开、刷新后都在。
		await b.escape();
		await b.wait(`!${has("[data-me]")}`);
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/instructions");
		await b.wait(`${value(NOTE)}===${JSON.stringify(full)}`);
		assert.equal((await idsIn(page, pi, InstructionsKind.name)).length, 1);

		// “高级”里没有重复的大标题和“你”那一组。
		await b.click(section("advanced"));
		await b.wait(has("[data-things-workspace-settings]"));
		for (const part of ["[data-things-head]", "[data-things-account]"])
			assert.ok(
				await b.evaluate(`[...document.querySelectorAll('${part}')].every((e)=>!e.checkVisibility())`),
				part,
			);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("电脑：外部工具加在全局，项目设置只有自己的几样，改过的能恢复", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	const by = { kind: "person", person: page.as.person } as const;
	const { pi, project, templates } = await store(page, async (things, ctx) => {
		const below = await things.children(things.pi, ctx);
		const found = below.find((row) => row.kind === Project.name)?.workspace as WorkspaceId;
		const rows = await things.placesIn(things.pi, ctx);
		return {
			pi: things.pi,
			project: found,
			templates: rows.find((row) => row.kind === TemplatesKind.name)?.thing as ThingId,
		};
	});
	const nameNow = () => store(page, async (things, ctx) => (await things.workspace(project, ctx))?.name);
	try {
		// 加外部工具的弹窗叠在设置弹窗上；加完直接看它，设置弹窗还开着。
		await page.open("/?app=pi.coding.app&modal=pi.chrome.me/external-tools");
		await b.wait(has("[data-hooty-add]"));
		await b.click("[data-hooty-add]");
		await b.wait(has("[data-mcp-make] input[type=text]"));
		await b.type("[data-mcp-make] input[type=text]", "https://tools.example.com/mcp");
		await b.click("[data-things-make-go]:not([data-disabled])");
		await b.wait(`${has("[data-mcp-settings]")} && ${has(BACK)} && !${has("[data-mcp-make]")}`);
		assert.ok(await b.evaluate(has(shown("external-tools"))));
		assert.equal((await idsIn(page, pi, McpServerKind.name)).length, 1);
		await b.click(BACK);
		await b.wait(`document.querySelectorAll("[data-hooty-thing]").length===1`);

		// 项目菜单里的“设置”直接打开这个项目。
		await b.escape();
		await b.wait(`!${has("[data-me]")}`);
		await b.click("[data-coding-item-of=place] [data-coding-more]");
		await b.click(MENU_SETTINGS);
		const PROJECT = `[data-hooty-project-settings="${project}"]`;
		await b.wait(`${has(PROJECT)} && ${has(`${PROJECT} ${NOTE}`)} && ${has(`${PROJECT} [data-hooty-project-name]`)}`);
		// 没单独改过，就不多出一组；全局的外部工具也不混进来。
		assert.ok(!(await b.evaluate(has("[data-hooty-changed]"))));
		assert.ok(!(await b.evaluate(has(`${PROJECT} [data-hooty-thing]`))));

		// 改名：清空会还原，回车保存。
		const NAME = "[data-hooty-project-name]";
		await b.evaluate(`${q(NAME)}.select()`);
		await b.type(NAME, " ");
		await b.enter();
		await b.wait(`${value(NAME)}==="P"`);
		await b.evaluate(`${q(NAME)}.select()`);
		await b.type(NAME, "2");
		await b.enter();
		await b.wait(`${q("[data-coding-places]")}.textContent.includes(${value(NAME)})`);
		const renamed = await b.evaluate<string>(value(NAME));
		assert.equal(await nameNow(), renamed);
		assert.notEqual(renamed, "P");

		// 项目说明只写在项目里。
		await b.type(NOTE, "写短一点");
		await b.wait(`${q(NOTE)}.dataset.hootyNote!==""`);
		assert.equal((await idsIn(page, project, InstructionsKind.name)).length, 1);
		assert.equal((await idsIn(page, pi, InstructionsKind.name)).length, 0);

		// 单独改过的三种：自己的一份、停用了的、整个不用全局的。逐个恢复，最后这一组消失。
		await store(page, async (things, ctx) => {
			await things.make({ workspace: project, kind: SkillsKind.name, name: "Skills", input: {}, by }, ctx);
			await things.setSwitch({ workspace: project, item: { kind: "thing", thing: templates }, shown: false }, ctx);
			await things.setDefaults({ workspace: project, showsThings: false }, ctx);
		});
		const restores = `document.querySelectorAll("[data-hooty-changed] [data-hooty-restore]").length`;
		await b.wait(`${restores}>=2`);
		await b.click("[data-hooty-changed] [data-hooty-restore]");
		await b.wait(`${restores}===2`);
		await b.click("[data-hooty-changed] [data-hooty-restore]");
		await b.wait(has("[data-things-confirm-go]"));
		assert.equal((await idsIn(page, project, SkillsKind.name)).length, 1, "确认前不删");
		await b.click("[data-things-confirm-go]");
		await b.wait(`${restores}===1`);
		assert.equal((await idsIn(page, project, SkillsKind.name)).length, 0);
		await b.click("[data-hooty-changed] [data-hooty-restore]");
		await b.wait(`!${has("[data-hooty-changed]")}`);

		// 回到所有项目。
		await b.click(BACK);
		await b.wait(`${has(`[data-hooty-project="${project}"]`)} && !${has(PROJECT)}`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("手机：齿轮先到栏目列表，点进去占满屏，能一级级返回", { skip: BROWSER_SKIP }, async () => {
	const page = await open(PHONE);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has(START));
		await b.click("[data-coding-rail-open]");
		await b.wait(has("[data-coding-drawer] [data-coding-pi-settings]"));
		// 等抽屉滑到位再点，不然会点到旁边的收件箱。
		await b.wait(`${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`);
		await b.click("[data-coding-drawer] [data-coding-pi-settings]");
		await b.wait(`${has(`[data-me-sections] ${section("models")}`)}`);
		await b.click(section("projects"));
		// 每一页都是滑进来的，停稳了再点，不然会点空。
		await b.wait(has("[data-hooty-project]"));
		await b.settled(shown("projects"));
		await b.click("[data-hooty-project]");
		await b.wait(`${has("[data-hooty-project-settings]")} && ${has(NOTE)}`);
		await b.settled(shown("projects"));
		assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
		await b.click(BACK);
		await b.wait(has("[data-hooty-project]"));
		await b.settled(shown("projects"));
		await b.click("[data-me-back]");
		await b.wait(has(section("models")));

		// 从项目菜单打开：抽屉收起后弹窗还在，系统返回直接关掉它。
		await page.open("/?app=pi.coding.app");
		await b.wait(has(START));
		await b.click("[data-coding-rail-open]");
		await b.wait(`${has("[data-coding-drawer]")} && ${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`);
		await b.click("[data-coding-drawer] [data-coding-item-of=place] [data-coding-more]");
		// 面板从底下滑上来，停稳了再点。
		await b.wait(has(MENU_SETTINGS));
		await b.settled("[data-coding-menu-sheet]");
		await b.click(MENU_SETTINGS);
		await b.wait(`${has("[data-hooty-project-settings]")} && !${has("[data-coding-drawer]")}`);
		await b.back();
		await b.wait(`!${has("[data-me]")} && ${has(START)}`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
