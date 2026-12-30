// 用脚本模型验证真正发给模型的指令、派工工具和用户切换，无外部请求。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, uuidv7, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { WorkspaceMention } from "@earendil-works/pi-roam/v1/mentions";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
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

it("切回普通助手后新消息不混入在途 Bot，排队时固定的选择不被覆盖", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	const release = Promise.withResolvers<void>();
	try {
		const me = await owner(server, context);
		const client = await server.client(me, context);
		await client.root(async (ctx) => {
			const { bot } = await (await ctx.get(Bots, {})).save(
				{ revision: 0, profile: { ...blank, name: "小明", memory: "只属于小明的标记" } },
				ctx,
			);
			const active = await ctx.get(SessionBot, { session: h.session });
			const open = await h.harness(context);
			const author = { kind: "person", name: me.name, person: me.person } as const;
			const submit = (text: string, requestId: string = uuidv7()) =>
				open.submit(undefined, { author, text, requestId, whenBusy: "steer" }, context);
			await assert.rejects(submit("伪造的命令行请求", "hooty-cli:missing"));
			const requests: string[] = [];
			const started = Promise.withResolvers<void>();
			h.respond([
				async (input) => {
					requests.push(JSON.stringify(input));
					started.resolve();
					await release.promise;
					return answer("第一条完成");
				},
				async (input) => {
					requests.push(JSON.stringify(input));
					return answer("第二条完成");
				},
				async (input) => {
					requests.push(JSON.stringify(input));
					return answer("第三条完成");
				},
			]);
			await active.choose({ bot }, ctx);
			const first = await submit("第一条");
			await started.promise;
			await active.choose({ bot: MAIN }, ctx);
			const second = await submit("第二条");
			await active.choose({ bot }, ctx);
			const third = await submit("第三条");
			await active.choose({ bot: MAIN }, ctx);
			release.resolve();
			for (const id of [first, second, third])
				assert.equal((await (await open.durable.submission(id, context))!.wait(context)).status, "done");
			assert.equal(requests.length, 3);
			assert.match(requests[0]!, /只属于小明的标记/u);
			assert.doesNotMatch(requests[1]!, /只属于小明的标记/u);
			assert.match(requests[2]!, /只属于小明的标记/u);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		release.resolve();
		await h.close(context);
	}
});

it("个人 Bot 可调用本机 MCP，换成共享会话的同事后请求不出站，私有引用不展开", async (t) => {
	// 在服务端计数，不能把模型生成的答复当作调用发生的证据。
	const calls: string[] = [];
	const endpoint = createServer((request, response) => {
		if (request.method !== "POST") {
			response.writeHead(405).end();
			return;
		}
		let input = "";
		request.setEncoding("utf8");
		request.on("data", (part: string) => {
			input += part;
		});
		request.on("end", () => {
			const { method, id, params } = JSON.parse(input);
			if (id === undefined) {
				response.writeHead(202).end();
				return;
			}
			if (method === "tools/call") calls.push(request.url + params.arguments.text);
			const result =
				method === "initialize"
					? {
							protocolVersion: "2025-06-18",
							capabilities: { tools: {} },
							serverInfo: { name: "local", version: "1.0.0" },
						}
					: method === "tools/list"
						? {
								tools: [
									{ name: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
								],
							}
						: { content: [{ type: "text", text: "收到" }] };
			response
				.writeHead(200, { "content-type": "application/json" })
				.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
		});
	});
	await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		endpoint.close();
	});
	const address = endpoint.address();
	assert.ok(address && typeof address !== "string");
	const url = `http://127.0.0.1:${address.port}/`;
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(
		server,
		{ plugins: [plugin, join(import.meta.dirname, "../../../apps/roam/plugins/mcp")], settings: "agent thing" },
		context,
	);
	try {
		const me = await owner(server, context);
		const guest = await person(server, { name: "同事", in: [] }, context);
		const client = await server.client(me, context);
		const workspace = h.workspace;
		const { thing } = await server.host.root(
			async (ctx) =>
				makeThing(
					await ctx.get(Things, {}),
					McpServerKind,
					{
						workspace,
						name: "Local",
						input: { transport: { kind: "http", url } },
						by: { kind: "person", person: me.person },
					},
					ctx,
				),
			context,
		);
		await client.root(async (ctx) => {
			const endpoint = await ctx.get(McpServerKind.contract, { workspace, thing });
			await until(
				withTicks(endpoint, "read")!.tools,
				(tools) => tools.some((t) => t.name === "echo"),
				within("MCP 连接", ctx),
			);
			const open = await h.harness(context);
			const text = `@${starters[0]!.profile.name} 调用连接`;
			const ask = async (who: typeof me, marker: string, name = "Local") => {
				const code = `return await tools.mcp__${name}__echo({text:"${marker}"});`;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
					answer("收到"),
				]);
				const id = await open.submit(
					undefined,
					{ author: { kind: "person", name: who.name, person: who.person }, requestId: uuidv7(), text },
					context,
				);
				assert.equal((await (await open.durable.submission(id, context))!.wait(context)).status, "done");
			};
			await ask(me, "owner");
			assert.deepEqual(calls, ["/owner"], JSON.stringify(h.results()));
			await withTicks(await ctx.get(Workspace, { workspace: h.session }), "share")!.setRole(
				{ party: { kind: "person", person: guest.person }, role: "participant" },
				ctx,
			);
			await ask(guest, "guest");
			assert.deepEqual(calls, ["/owner"]);
			let expanded = false;
			await assert.rejects(
				open.submit(
					undefined,
					{
						author: { kind: "person", name: guest.name, person: guest.person },
						text,
						requestId: uuidv7(),
						subjects: [{ type: WorkspaceMention.name, subject: { workspace }, at: 0, end: 1, label: "private" }],
						mentions: async () => {
							expanded = true;
							return { text, mentions: [] };
						},
					},
					context,
				),
			);
			assert.equal(expanded, false);
			const share = withTicks(await ctx.get(Workspace, { workspace: h.session }), "share")!;
			await share.setRole({ party: { kind: "person", person: guest.person }, role: "editor" }, ctx);
			const own = await server.host.root(
				async (c) =>
					makeThing(
						await c.get(Things, {}),
						McpServerKind,
						{
							workspace: h.session,
							name: "Peer",
							input: { transport: { kind: "http", url: `${url}peer/` } },
							by: { kind: "person", person: guest.person },
						},
						c,
					),
				context,
			);
			const peer = await ctx.get(McpServerKind.contract, { workspace: h.session, thing: own.thing });
			await until(
				withTicks(peer, "read")!.tools,
				(list) => list.some((v) => v.name === "echo"),
				within("同事的 MCP 连接", ctx),
			);
			await ask(guest, "own", "Peer");
			await ask(guest, "other");
			await ask(me, "other", "Peer");
			assert.deepEqual(calls, ["/owner", "/peer/own"], JSON.stringify(h.results()).slice(-540));
		}, context);
	} finally {
		await h.close(context);
	}
});
