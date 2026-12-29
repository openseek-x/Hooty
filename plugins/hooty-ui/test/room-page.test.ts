// 使用真实页面和脚本模型。桌面、手机都验证公开讨论、私聊和写稿的交接。
import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, uuidv7, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { ServerCommands } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE, person } from "@earendil-works/pi-roam/v1/testing";
import { Bots, MAIN } from "../bots.ts";
import { Discussion } from "../room.ts";
import { has, open, q, START } from "./open.ts";

const input = "[data-room-input]";
const ready = has(input);
const text = `${q(input)}?.value`;
const send = "[data-room-send]:not(:disabled)";
const thread = "[data-room-lane=group]";
const reply = "[data-room-entry=reply]";
const profile = "[data-room-profile][data-open]";
const header = "[data-bot-room]";
const shortCode = `${q(header)}.ariaLabel.split(" · ").at(-1)`;

async function openTeam(page: Awaited<ReturnType<typeof open>>, phone: boolean, body: string) {
	const b = page.browser;
	const mate = await person(page.server, { name: "小周", in: [] }, context);
	const host = await page.server.client(page.as, context);
	const { session } = await host.root(
		async (ctx) =>
			(await ctx.get(Bots, {})).createRoom(
				{ name: "一起写", people: [mate.person], bots: [MAIN], model: null },
				ctx,
			),
		context,
	);
	const guest = await page.server.client(mate, context);
	await guest.root(
		async (ctx) =>
			(await ctx.get(Discussion, { session })).send({ text: body, request: uuidv7(), privately: false }, ctx),
		context,
	);
	await page.open("/");
	if (phone) {
		await b.wait(has("[data-coding-rail-open]"));
		await b.click("[data-coding-rail-open]");
		await b.wait(`${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`);
	}
	const row = `[data-room-open='${session}']`;
	await b.wait(has(row));
	await b.click(row);
	return { mate, host, session };
}

it("会话两边的留白都能滚动群聊，顶部入口收进主顶栏且底部输入框保持原位", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await openTeam(page, false, "讨论记录\n".repeat(60));
		await b.settled(input);
		const top = `${q(thread)}.scrollTop`;
		await b.wait(`${top}>0`);
		const people = await b.box("[data-title-bar] [data-room-people]");
		const paper = await b.box("[data-title-bar] [data-room-paper]");
		assert.ok(people.y < paper.y + paper.height && paper.y < people.y + people.height);
		assert.equal(await b.evaluate(has(`${thread} [data-room-people]`)), false);
		const editor = await b.box(input);
		const panel = await b.box(thread);
		const entry = await b.box("[data-room-entry=post]");
		const sidebar = await b.box("[data-coding-sidebar]");
		assert.ok(panel.x >= sidebar.x + sidebar.width);
		assert.ok(panel.x < entry.x && panel.x + panel.width > entry.x + entry.width);
		assert.ok(editor.x >= entry.x && editor.x + editor.width <= entry.x + entry.width);
		const left = (panel.x + entry.x) / 2;
		const right = (entry.x + entry.width + panel.x + panel.width) / 2;
		const y = panel.y + panel.height / 2;
		for (const [x, at, deltaY] of [
			[left, y, -160],
			[right, y, 160],
			[right, editor.y, -160],
			[left, panel.y + 16, 160],
		]) {
			const before = await b.evaluate<number>(top);
			await b.call("Input.dispatchMouseEvent", { type: "mouseWheel", x, y: at, deltaX: 0, deltaY });
			await b.wait(`${top} ${deltaY < 0 ? "<" : ">"} ${before}`);
			assert.deepEqual(await b.box("[data-title-bar] [data-room-people]"), people);
			assert.deepEqual(await b.box("[data-title-bar] [data-room-paper]"), paper);
			assert.deepEqual(await b.box(input), editor);
		}
		await b.click("[data-room-entry=post] [data-room-identity]");
		await b.wait(has(profile));
		assert.ok((await b.text(profile)).includes("小周"));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

for (const size of [DESKTOP, PHONE]) {
	const phone = size === PHONE;
	it(
		`群聊头像与名字共用资料卡，权限变更和移除同步生效 ${phone ? "手机" : "桌面"}`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size);
			const b = page.browser;
			try {
				const { mate, host, session } = await openTeam(page, phone, "你好");
				const member = "[data-room-entry=post] [data-room-identity=person]";
				await b.wait(has(member));
				await b.settled(member);
				const { x, y, width, height } = await b.box(`${member} > [aria-hidden]`);
				const point = { x: x + width / 2, y: y + height / 2 };
				if (phone) {
					await b.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
					await b.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
				} else {
					await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
					await b.wait(has(profile));
					await b.click(`${member} strong`);
					await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
				}
				await b.wait(has(profile));
				assert.ok((await b.text(profile)).includes("小周"));
				assert.ok((await b.text(profile)).includes(await b.evaluate<string>(shortCode)));
				const access = q(`${profile} dd:last-child`);
				const before = await b.evaluate(`${access}.textContent`);
				await host.root(
					async (ctx) =>
						(await ctx.get(Discussion, { session })).paperAccess({ person: mate.person, write: false }, ctx),
					context,
				);
				await b.wait(`${access} && ${access}.textContent!==${JSON.stringify(before)}`);
				await b.escape();
				await b.wait(`!${q(profile)}`);
				await b.click("[data-room-bots]");
				const bot = "[data-room-member=hooty] [data-room-identity]";
				await b.wait(has(bot));
				await b.click(`${bot} strong`);
				await b.wait(has(profile));
				assert.ok((await b.text(profile)).includes("Hooty"));
				await b.escape();
				await b.wait(`!${q(profile)}`);
				assert.ok(await b.evaluate(has(bot)));
				await b.click(bot);
				await b.wait(has(profile));
				await host.root(
					async (ctx) => (await ctx.get(Discussion, { session })).removeBot({ bot: MAIN }, ctx),
					context,
				);
				await b.wait(`!${q(bot)} && !${q(profile)}`);
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);

	it(`群聊点名、采纳与私聊带回 ${phone ? "手机" : "桌面"}`, { skip: BROWSER_SKIP }, async () => {
		const page = await open(size, ["**模型的回答**\n\n- 核实时间\n- ![附件](https://example.invalid/mock.png)"]);
		const b = page.browser;
		try {
			await person(page.server, { name: "小周", in: [] }, context);
			await page.open("/");
			await b.wait(has(START));
			if (phone) {
				await b.click("[data-coding-rail-open]");
				await b.wait(`${q("[data-coding-drawer]")}.getBoundingClientRect().left===0`);
			}
			await b.click("[data-bot-add]");
			await b.click("[data-bot-group]");
			// 成员列表加载后弹窗会重新居中，先等列表就绪再定位群名输入框。
			await b.wait(has("[data-room-person]"));
			await b.settled("[data-hooty-bot-dialog]");
			const name = "一起写".repeat(24);
			await b.type("[data-bot-room-name]", name);
			assert.equal(await b.evaluate(`${q("[data-bot-room-name]")}.value`), name);
			await b.click("[data-room-bot=plan]");
			await b.click("[data-room-person]");
			await b.click("[data-bot-room-create]");
			await b.wait(ready);
			await b.wait(`${q(input)}.getBoundingClientRect().width>0`);
			assert.equal(await b.evaluate(has("[data-bot-picker]")), false);
			await b.click("[data-room-mention-trigger]");
			await b.wait(has("[data-room-option=Hooty]"));
			await b.click("[data-room-option=Hooty]");
			await b.wait(`${text}==='@Hooty '`);
			await b.type(input, "请提醒 @");
			await b.wait(has("[data-room-option=小周]"));
			assert.ok(await b.evaluate(has("[data-room-option=小周] small")));
			assert.equal(await b.evaluate(has("[data-room-option=Hooty]")), false);
			if (phone) await b.click("[data-room-option=小周]");
			else {
				await b.type(input, "小周");
				await b.enter();
			}
			await b.wait(`${text}==='@Hooty 请提醒 @小周 '`);
			await b.type(input, "明天交初稿");
			await b.click(send);
			await b.wait(`${q(reply)}?.innerText.includes('模型的回答')`);
			assert.ok(await b.evaluate(`${q("[data-room-entry=post] [data-room-target]")}.textContent==='@Hooty'`));
			const answer = `${reply} [data-room-answer]`;
			assert.ok(await b.evaluate(has(`${answer} strong`)));
			assert.ok(await b.evaluate(has(`${answer} li a`)));
			assert.equal(await b.evaluate(has(`${answer} img`)), false);
			assert.ok(await b.evaluate(has(`${reply} [data-room-copy]`)));
			await b.wait(`${text}===''`);
			assert.equal(await b.evaluate(has("[data-room-entry=offer]")), false);
			await b.type(input, "@小周 明天交初稿");
			await b.click(send);
			await b.wait(has("[data-room-entry=offer] [data-room-adopt]"));
			const origin = "[data-room-entry=offer] details";
			await b.click(`${origin} summary`);
			await b.wait(has(`${origin}[open]`));
			assert.equal(await b.evaluate(`${q(`${origin} blockquote`)}.innerText`), "@小周 明天交初稿");
			await b.click(`${origin} summary`);
			await b.wait(`!${q(`${origin}[open]`)}`);
			await b.click("[data-room-entry=offer] [data-room-adopt]");
			await b.wait(`!${q("[data-room-entry=offer] [data-room-adopt]")}`);
			await b.click("[data-room-paper]");
			await b.wait(`${q("[data-room-note]")}?.innerText.includes('小周 · 明天交初稿')`);
			const code = q("[data-hooty-bot-dialog] [data-room-code]");
			assert.equal(await b.evaluate(`${code}.textContent`), await b.evaluate(shortCode));
			assert.ok(await b.evaluate(`${code}.clientWidth > 0 && ${code}.scrollWidth <= ${code}.clientWidth`));
			await b.escape();
			await b.wait(`!${q("[data-room-note]")}`);
			await b.type(input, "留在群的草稿");
			await b.click("[data-room-private]");
			await b.wait(`${has("[data-room-lane=private]")}&&${text}===''`);
			await b.type(input, "私下的想法");
			await b.click("[data-room-back]");
			await b.wait(`${text}==='留在群的草稿'`);
			await b.click("[data-room-private]");
			await b.wait(`${text}==='私下的想法'`);
			await b.click(send);
			await b.wait(has("[data-room-return]"));
			await b.click("[data-room-return]");
			await b.wait(has("[data-room-confirm]"));
			await b.evaluate(`${q("[data-room-return-text]")}.select()`);
			await b.call("Input.insertText", { text: "确认发布" });
			await b.click("[data-room-confirm]");
			await b.wait(`${q(thread)}?.innerText.includes('确认')`);
			await b.wait(`${text}==='留在群的草稿'`);
			assert.equal(await b.evaluate(`${q(thread)}.innerText.includes(\x27私下的想法\x27)`), false);
			assert.equal(
				await b.evaluate(
					`document.documentElement.scrollWidth<=innerWidth && ${q(input)}.getBoundingClientRect().bottom <= innerHeight`,
				),
				true,
			);
			await b.click("[data-room-recall]");
			await b.wait(has("[data-room-accept=recall]"));
			await b.escape();
			await b.wait(`!${q("[data-room-accept=recall]")}`);
			assert.ok(await b.evaluate(has(reply)));
			await b.click("[data-room-recall]");
			await b.wait(has("[data-room-accept=recall]"));
			await b.click("[data-room-accept=recall]");
			await b.wait(`!${q(reply)} && !${q("[data-hooty-bot-dialog]")}`);
			assert.ok(await b.evaluate(has("[data-room-entry=offer]")));
			await b.click("[data-room-bots]");
			await b.wait(has("[data-room-remove=hooty]"));
			assert.ok(await b.evaluate(`${code}.clientWidth > 0 && ${code}.scrollWidth <= ${code}.clientWidth`));
			await b.click("[data-room-create-bot]");
			await b.wait(has("[data-bot-name]"));
			assert.equal(await b.evaluate(has("[data-bot-memory]")), false);
			await b.type("[data-bot-name]", "核对资料".repeat(14));
			await b.click("[data-room-save-bot]:not(:disabled)");
			await b.wait("document.querySelectorAll('[data-room-edit]').length===2");
			await b.click("[data-room-edit]");
			await b.wait(has("[data-bot-name]"));
			await b.type("[data-bot-name]", "新");
			await b.click("[data-room-save-bot]:not(:disabled)");
			await b.wait(has("[data-room-remove=hooty]"));
			assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
			await b.click("[data-room-remove=hooty]");
			await b.wait(has("[data-room-accept=remove]"));
			await b.click("[data-room-accept=remove]");
			await b.wait(`!${q("[data-hooty-bot-dialog]")}`);
			assert.equal(await b.evaluate(text), "留在群的草稿");
			await b.click("[data-room-private]");
			await b.wait(has("[data-room-lane=private]"));
			await b.click("[data-bot-picker]");
			await b.wait(has("[data-bot-pick]"));
			assert.equal(await b.evaluate(has("[data-bot-pick=hooty]")), false);
			await b.click("[data-bot-pick]");
			await b.click("[data-room-back]");
			await b.wait(has(send));
			assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
			assert.deepEqual(b.errors, []);
		} finally {
			await page.close(context);
		}
	});
}
it("个人回复只带入可编辑摘录，取消不建群", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["甲，乙"]);
	const b = page.browser;
	try {
		await person(page.server, { name: "小周", in: [] }, context);
		await page.open("/");
		await b.wait(has(START));
		await b.type(`${START} [data-message]`, "开场");
		await b.click(`${START} [data-composer-send]:not([data-disabled])`);
		await b.wait(has("[data-transcript-action=invite]"));
		await b.click("[data-transcript-action=invite]");
		await b.wait(`${q("[data-room-excerpt]")}?.value==='甲，乙'`);
		await b.escape();
		await b.wait(`!${q("[data-room-excerpt]")}`);
		assert.equal(await b.evaluate(has(thread)), false);
		await b.click("[data-transcript-action=invite]");
		await b.wait(`${has("[data-room-excerpt]")} && ${has("[data-room-person]")}`);
		await b.settled("[data-hooty-bot-dialog]");
		await b.type("[data-bot-room-name]", "新讨论");
		await b.click("[data-room-person]");
		await b.evaluate(`${q("[data-room-excerpt]")}.select()`);
		await b.call("Input.insertText", { text: "甲" });
		await b.wait(`${q("[data-room-excerpt]")}.value==='甲'`);
		await b.click("[data-bot-room-create]");
		await b.wait(has("[data-room-entry=excerpt]"));
		assert.equal(await b.evaluate(`${q(thread)}.innerText.includes('乙')`), false);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("同名群在侧栏和设置有独立短号，切群后草稿、写入和消息摘要不会串群", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP, ["好的"]);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has("[data-bot-add]"));
		const create = async () => {
			const previous = await b.evaluate<string | null>(`${q("[data-room-root]")}?.dataset.roomRoot??null`);
			await b.click("[data-bot-add]");
			await b.click("[data-bot-group]");
			await b.type("[data-bot-room-name]", "一起写");
			await b.click("[data-bot-room-create]");
			await b.wait(
				`${ready}&&!${q("[data-bot-room-name]")}&&${q("[data-room-root]")}.dataset.roomRoot!==${JSON.stringify(previous)}`,
			);
			return b.evaluate<string>(`${q("[data-room-root]")}.dataset.roomRoot`);
		};
		const a = await create();
		await b.type(input, "明天交初稿");
		await b.click(send);
		await b.wait(has("[data-room-entry=offer]"));
		await b.wait(`${text}===''`);
		await b.type(input, "A 的草稿");
		const second = await create();
		assert.notEqual(a, second);
		await b.wait(`${text}===''`);
		await b.type(input, "B 的草稿");
		await b.wait("document.querySelectorAll('[data-bot-list=rail] [data-room-open]').length===2");
		const one = `[data-room-open='${a}']`;
		const two = `[data-room-open='${second}']`;
		await b.wait(has(`${two}[aria-current=page]`));
		const title = await b.evaluate<string>(`${q(one)}.title`);
		assert.notEqual(title, await b.evaluate(`${q(two)}.title`));
		assert.ok(await b.evaluate(`${q(one)}.textContent.includes('明天交初稿')`));
		await b.click("[data-bot-manage]");
		await b.wait(has(`[data-bot-list=settings] ${one}`));
		assert.equal(await b.evaluate(`${q(`[data-bot-list=settings] ${one}`)}.title`), title);
		await b.click(`[data-bot-list=settings] ${one}`);
		await b.wait(`${text}==='A 的草稿'`);
		await b.wait(has(`${one}[aria-current=page]`));
		assert.equal(await b.evaluate(has(`${two}[aria-current=page]`)), false);
		await b.click("[data-room-adopt]");
		await b.click("[data-room-paper]");
		await b.wait(has("[data-room-note]"));
		await b.type("[data-room-append]", "第二段");
		await b.click("[data-room-note-save]");
		await b.wait("document.querySelectorAll('[data-room-note]').length===2");
		await b.escape();
		await b.wait(`!${q("[data-room-note]")}`);
		await b.click(two);
		await b.wait(`${text}==='B 的草稿'`);
		await b.click("[data-room-paper]");
		await b.wait(has("[data-room-append]"));
		assert.equal(await b.evaluate(has("[data-room-note]")), false);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("文稿邀请默认带入选段，预览前后不改个人内容", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has("[data-bot-chat=plan]"));
		await b.click("[data-bot-chat=plan]");
		await b.wait(has("[data-bot-paper]"));
		await b.click("[data-bot-paper]");
		const field = "[data-paper-text]";
		await b.type(field, "甲段和乙段");
		await b.evaluate(`${q(field)}.setSelectionRange(0,2)`);
		await b.wait(has("[data-paper-pane] [data-room-invite]"));
		await b.click("[data-paper-pane] [data-room-invite]");
		await b.wait(has("[data-room-excerpt]"));
		assert.equal(await b.evaluate(`${q("[data-room-excerpt]")}.value`), "甲段");
		await b.escape();
		await b.wait(`!${q("[data-room-excerpt]")}`);
		assert.equal(await b.evaluate(`${q(field)}.value`), "甲段和乙段");
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});

it("仅有群会话授权的成员可从侧栏接收一次点名，撤权后摘要和原文一并消失", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage(
		{
			plugins: [join(import.meta.dirname, "..")],
			viewport: DESKTOP,
			colorScheme: "dark",
			as: async (server, ctx) => person(server, { name: "小周", in: [] }, ctx),
		},
		context,
	);
	const b = page.browser;
	try {
		const client = await page.server.client(await owner(page.server, context), context);
		await client.root(async (ctx) => {
			const library = await ctx.get(Bots, {});
			const make = () =>
				library.createRoom({ name: "一起写", bots: [MAIN], model: null, people: [page.as.person] }, ctx);
			const first = await make(),
				second = await make();
			const room = await ctx.get(Discussion, first);
			await room.send({ request: uuidv7(), text: "@小周 明天交初稿", privately: false }, ctx);
			const a = `[data-room-open='${first.session}']`,
				other = `[data-room-open='${second.session}']`;
			await page.open("/");
			await b.wait(`${has(a)} && ${has(other)}`);
			assert.equal(await b.evaluate(has("[data-bot-add]")), false);
			assert.notEqual(await b.evaluate(`${q(a)}.title`), await b.evaluate(`${q(other)}.title`));
			await b.click(a);
			await b.wait(has("[data-room-adopt]"));
			assert.equal(await b.evaluate("document.querySelectorAll('[data-room-mention]').length"), 1);
			assert.equal(await b.evaluate(has("[data-room-recall]")), false);
			await b.click("[data-room-bots]");
			await b.wait(has("[data-room-member]"));
			assert.ok(await b.evaluate(has("[data-room-member-person] [data-room-identity=person]")));
			assert.equal(await b.evaluate(has("[data-room-remove]")), false);
			await b.escape();
			await b.wait(`!${q("[data-hooty-bot-dialog]")}`);
			await b.click("[data-room-paper]");
			await b.type("[data-room-append]", "先留在本群的草稿");
			await b.escape();
			await b.wait(`!${q("[data-room-append]")}`);
			await b.click(other);
			await b.wait(has(`[data-bot-room='${second.session}']`));
			await b.click("[data-room-paper]");
			await b.wait(has("[data-room-append]"));
			assert.equal(await b.evaluate(`${q("[data-room-append]")}.value`), "");
			await b.escape();
			await b.wait(`!${q("[data-room-append]")}`);
			await b.click(a);
			await b.wait(has("[data-room-adopt]"));
			await b.click("[data-room-paper]");
			await b.wait(`${q("[data-room-append]")}?.value==="先留在本群的草稿"`);
			const party = { kind: "person", person: page.as.person } as const;
			const share = withTicks(await ctx.get(Workspace, { workspace: first.session }), "share")!;
			await share.setRole({ party, role: "viewer" }, ctx);
			await b.wait(`!${q("[data-room-append]")} && !${q("[data-room-input]")} && ${has("[data-room-entry=offer]")}`);
			assert.equal(await b.evaluate(has("[data-room-adopt]")), false);
			await share.unsetRole({ party }, ctx);
			await b.wait(
				`!${q(a)} && ${has(other)} && !${q("[data-hooty-bot-dialog]")} && !document.body.innerText.includes("明天交初稿")`,
			);
			assert.deepEqual(b.errors, []);
		}, context);
	} finally {
		await page.close(context);
	}
});

it("CLI 结构化点名在手机深色群聊中显示，长名字不挤出视口", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage(
		{
			plugins: [join(import.meta.dirname, "..")],
			viewport: PHONE,
			colorScheme: "dark",
			as: async (server, ctx) => person(server, { name: "同名成员".repeat(10), in: [] }, ctx),
		},
		context,
	);
	const { browser: b, server } = page;
	try {
		const me = await owner(server, context);
		const client = await server.client(me, context);
		const { session } = await client.root(
			async (ctx) =>
				(await ctx.get(Bots, {})).createRoom(
					{ name: "测试", bots: [MAIN], people: [page.as.person], model: null },
					ctx,
				),
			context,
		);
		const { token } = await (await server.host.get(SignIns, {}, context)).issue(
			{ person: me.person, name: me.name, kind: "device", provider: "test", subject: me.person, label: "CLI" },
			context,
		);
		const cli = (await server.host.registry(ServerCommands, context)).value.get("hooty-bot")!;
		const result = await cli.run(context, {
			token,
			request: {
				op: "room send",
				room: session,
				mention: [page.as.person],
				text: "一起看下这份材料",
				requestId: "phone",
			},
		});
		assert.ok((result as { ok: boolean }).ok);
		await page.open("/");
		await b.wait(has("[data-coding-rail-open]"));
		await b.click("[data-coding-rail-open]");
		const group = `[data-room-open='${session}']`;
		await b.wait(has(group));
		await b.click(group);
		await b.wait(has("[data-room-mention]"));
		assert.ok(await b.evaluate(`${q("[data-room-targets]")}.textContent.startsWith('@同名成员')`));
		await b.click("[data-room-targets] [data-room-identity]");
		await b.wait(has(profile));
		await b.settled(profile);
		assert.ok((await b.text(profile)).includes(page.as.name));
		assert.ok(await b.evaluate(`${q(profile)}.scrollWidth <= ${q(profile)}.clientWidth`));
		await b.click("[data-room-profile-close]");
		await b.wait(`!${q(profile)}`);
		await b.click("[data-room-entry=post] [data-room-identity=person]");
		await b.wait(has(profile));
		assert.ok((await b.text(profile)).includes(me.name));
		assert.equal(await b.evaluate(`${q(profile)}.querySelectorAll('dd').length`), 1);
		assert.ok(await b.evaluate("document.documentElement.scrollWidth<=innerWidth"));
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
