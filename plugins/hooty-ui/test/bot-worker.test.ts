// 用脚本模型验证真正发给模型的指令、派工工具和用户切换，无外部请求。
import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, person, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { BotStore } from "../bot-store.ts";
import { botPrompt, forTurn } from "../bot-worker.ts";
import { Bots, blank, MAIN, mainBot, SessionBot, starters, visibleBot } from "../bots.ts";

const plugin = join(import.meta.dirname, "..");
const subagents = join(import.meta.dirname, "../../../apps/roam/plugins/subagents");
const answer = (text: string) => fauxAssistantMessage([fauxText(text)]);

it("主 Bot 经会话内子 Agent 取得结果，个人 Bot 切换后按当前范围读取最新指令", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const me = await owner(server, context);
		const client = await server.client(me, context);
		const code =
			'return await tools.pi__subagents__tools__spawn({name:"Ideas",task:"Give one icebreaker",context:"fresh",tools:[],once:true})';
		h.respond([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			answer("book quiz"),
			answer("choose book quiz"),
		]);
		await h.ask("Plan a reading club", context);
		assert.match(h.sections().get("hooty-bot") ?? "", /automatically delegate/);
		assert.match(h.results()[0]?.text ?? "", /book quiz/);
		await client.root(async (ctx) => {
			const bots = await ctx.get(Bots, {});
			const item = await bots.save(
				{
					revision: 0,
					profile: {
						...blank,
						name: "Tester",
						role: "Review designs",
						instructions: "private-marker",
						memory: "memory-marker",
					},
				},
				ctx,
			);
			h.respond([answer("available")]);
			await h.ask("who can help?", context);
			assert.match(h.sections().get("hooty-bot") ?? "", /Review designs/);
			assert.doesNotMatch(h.sections().get("hooty-bot") ?? "", /private-marker/);
			const active = await ctx.get(SessionBot, { session: h.session });
			await active.choose({ bot: item.bot }, ctx);
			h.respond([answer("selected")]);
			await h.ask("one", context);
			assert.match(h.sections().get("hooty-bot") ?? "", /private-marker/);
			assert.match(h.sections().get("hooty-bot") ?? "", /memory-marker/);
			await bots.save({ ...item, profile: { ...item.profile, instructions: "changed-marker", memory: "" } }, ctx);
			await h.reload(context);
			h.respond([answer("edited")]);
			await h.ask("two", context);
			assert.match(h.sections().get("hooty-bot") ?? "", /changed-marker/);
			assert.doesNotMatch(h.sections().get("hooty-bot") ?? "", /memory-marker/);
			const history = await (await (await h.harness(context)).durable.root(context)).context(context);
			assert.equal(JSON.stringify(history.messages).includes("-marker"), false, "个人指令不进入可重放的会话上下文");
			const guest = await person(server, { name: "Guest", in: [] }, context);
			await withTicks(await ctx.get(Workspace, { workspace: h.session }), "share")!.setRole(
				{ party: { kind: "person", person: guest.person }, role: "participant" },
				ctx,
			);
			h.respond([answer("shared")]);
			await h.ask("three", context);
			assert.doesNotMatch(h.sections().get("hooty-bot") ?? "", /marker|Tester|automatically delegate/);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("句首点名只改变本轮本群角色，正文、旧消息和未加入的 Bot 不影响后续回答", () => {
	const members = [visibleBot(mainBot), visibleBot(starters[1]!)];
	const room = { group: true, members, selected: MAIN };
	const input = (text: string) => ({
		role: "user" as const,
		timestamp: 0,
		content: [
			{ type: "text" as const, text: '<sender kind="person" person="p1" name="Ann"/>' },
			{ type: "text" as const, text },
		],
	});
	const request = input("@理一理，规划生日会，和 @小周 一起");
	const turn = forTurn(room, [request]);
	assert.equal(turn.selected, members[1]!.bot);
	assert.equal(room.selected, MAIN);
	assert.equal(forTurn(room, [request, input("现在做什么？")]).selected, MAIN);
	assert.equal(forTurn(room, [input("@灵感搭子 写一段")]).selected, MAIN);
	assert.equal(forTurn(room, [input("@理一理的朋友 写一段")]).selected, MAIN);
	assert.equal(forTurn(room, [input("先问问 @理一理")]).selected, MAIN);
	assert.equal(forTurn({ ...room, group: false }, [request]).selected, members[1]!.bot);
	assert.equal(
		forTurn({ ...room, group: false, selected: members[1]!.bot }, [input("@Hooty 请帮忙")]).selected,
		members[1]!.bot,
	);
	const tools = ["pi__subagents__tools__spawn"];
	assert.doesNotMatch(botPrompt({ chat: turn, profile: null }, tools, true) ?? "", /automatically delegate/);
	assert.doesNotMatch(botPrompt({ chat: room, profile: null }, [], true) ?? "", /automatically delegate/);
	const withoutMain = { ...room, members: members.filter((b) => b.bot !== MAIN) };
	assert.doesNotMatch(botPrompt({ chat: withoutMain, profile: null }, tools, true) ?? "", /automatically delegate/);
});

it("群内模型请求只带入群的公开身份，点名后下一轮回到群默认角色", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const me = await owner(server, context);
		await server.host.root(async (ctx) => {
			const store = await ctx.get(BotStore, {});
			const personal = await store.save(
				{
					person: me.person,
					edit: {
						revision: 0,
						profile: { ...blank, name: "小步", role: "任务规划", instructions: "personal-only" },
					},
				},
				ctx,
			);
			const members = await store.roster({ person: me.person, selected: [MAIN, personal.bot] }, ctx);
			await store.bind(
				{ session: h.session, person: me.person, home: "", chat: { group: true, selected: MAIN, members } },
				ctx,
			);
		}, context);
		h.respond([answer("计划"), answer("已完成")]);
		await h.ask("@小步，给出第一步", context);
		const named = h.sections().get("hooty-bot") ?? "";
		assert.match(named, /任务规划/);
		assert.match(named, /Answer directly, without delegating/);
		assert.doesNotMatch(named, /personal-only|automatically delegate/);
		await h.ask("接下来做什么？", context);
		const next = h.sections().get("hooty-bot") ?? "";
		assert.match(next, /automatically delegate/);
		assert.doesNotMatch(next, /personal-only/);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("个人记忆进入请求后才共享，迟到的正文和工具调用不进会话", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	const release = Promise.withResolvers<void>();
	try {
		const guest = await person(server, { name: "小周", in: [] }, context);
		const client = await server.client(await owner(server, context), context);
		await client.root(async (ctx) => {
			const library = await ctx.get(Bots, {});
			const myself = await library.save(
				{ revision: 0, profile: { ...blank, name: "我的助手", memory: "个人材料标记" } },
				ctx,
			);
			const session = h.session;
			await (await ctx.get(SessionBot, { session })).choose({ bot: myself.bot }, ctx);
			const started = Promise.withResolvers<string>();
			h.respond([
				async (input) => {
					started.resolve(JSON.stringify(input));
					await release.promise;
					return fauxAssistantMessage(
						[fauxText("个人材料标记"), fauxToolCall("codemode", { code: "个人材料标记" })],
						{ stopReason: "toolUse" },
					);
				},
			]);
			const asking = h.ask("我喜欢什么", context);
			assert.match(await started.promise, /个人材料标记/);
			await withTicks(await ctx.get(Workspace, { workspace: session }), "share")!.setRole(
				{ party: { kind: "person", person: guest.person }, role: "participant" },
				ctx,
			);
			release.resolve();
			await asking;
			const main = await (await h.harness(context)).durable.root(context);
			assert.doesNotMatch(JSON.stringify((await main.context(context)).messages), /个人材料标记/);
			assert.deepEqual(h.results(), []);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		release.resolve();
		await h.close(context);
	}
});
