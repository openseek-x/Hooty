// 本地脚本模型覆盖真实的工作进程、子对话、会话权限和派工回执。
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context, Person, until, uuidv7, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { SubagentToolsKind } from "@earendil-works/pi-roam/v1/subagents";
import {
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Discover, Discoveries } from "../bot-work.ts";
import { type BotId, Bots, MAIN, mainBot, starters, visibleBot } from "../bots.ts";
import {
	advance,
	control,
	newWork,
	PersonalDispatch,
	planWork,
	RunDispatch,
	retryable,
	StartDispatch,
	WorkItem,
} from "../dispatch.ts";
import { stepRequest } from "../dispatch-worker.ts";
import { Discussion } from "../room.ts";
import { RoomStore } from "../room-store.ts";
import { SharedDesk } from "../shared-work.ts";
import { chooseThinking } from "./bot-model.ts";

const plugin = join(import.meta.dirname, "..");
const subagents = join(import.meta.dirname, "../../../apps/roam/plugins/subagents");
const answer = (text: string) => fauxAssistantMessage([fauxText(text)]);
const club = "给读书会想三个开场，挑一个最省准备的，帮我列出步骤。";
it("普通会话先出备选再选择，理一理接到的只有选中方案，最后由 Hooty 汇总", async (t) => {
	const plans: string[] = [];
	const prepare = DatabaseSync.prototype.prepare;
	t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
		if (sql.startsWith("SELECT") && sql.includes("hooty.ui.room-store:hooty.ui.assignments")) {
			plans.push(
				...prepare
					.call(this, `EXPLAIN QUERY PLAN ${sql}`)
					.all()
					.map((row) => String(row.detail)),
			);
		}
		return prepare.call(this, sql);
	});
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		await chooseThinking(h, "high");
		let selection: string | undefined;
		let selectionInput = "";
		let planning = "";
		h.respond([
			answer("备选甲乙丙"),
			({ messages }, options) => {
				selection = options?.reasoning;
				selectionInput = JSON.stringify(messages);
				return answer("选择乙，准备少");
			},
			({ messages }) => {
				planning = JSON.stringify(messages);
				return answer("步骤乙");
			},
			answer("汇总"),
		]);
		const msg = await h.ask(club, context);
		assert.equal(msg.status, "done");
		assert.equal(selection, "high", "主 Bot 选案沿用当前会话的推理档位");
		assert.match(selectionInput, /备选甲乙丙/);
		assert.doesNotMatch(selectionInput, /灵感搭子|理一理/, "选方案时不混入执行者名单");
		const client = await server.client(await owner(server, context), context);
		await client.root(async (ctx) => {
			const item = await ctx.get(WorkItem, { session: h.session, id: `p${msg.entry}` });
			const v = await until(item.view, () => true, ctx);
			assert.equal(v?.progress.choice, "选择乙，准备少");
			assert.deepEqual(
				v.progress.steps.map((s) => s.output),
				["备选甲乙丙", "步骤乙"],
			);
			assert.equal(v.stop || v.retry, false);
		}, context);
		assert.ok(
			plans.some((plan) => plan.includes("USING PRIMARY KEY (session=? AND id=?)")),
			plans.join("\n"),
		);
		assert.ok(!plans.some((plan) => plan.includes("SCAN") || plan.includes("TEMP B-TREE")));
		assert.match(planning, /选择乙，准备少/);
		assert.doesNotMatch(planning, /备选甲乙丙/);
		assert.match(h.sections().get("hooty-bot") ?? "", /步骤乙/);
		h.respond([answer("自己做"), answer("使用指定角色")]);
		await h.ask(`独立完成，${club}`, context);
		assert.match(h.sections().get("hooty-bot") ?? "", /Do not delegate/);
		await h.ask(`@理一理 ${club}`, context);
		assert.match(h.sections().get("hooty-bot") ?? "", /理一理/);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});
it("同名群只在原群给被点名者一张建议，明确点名 Hooty 时只有一份答复", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const guest = await person(server, { name: "小周", in: [] }, context);
	const pi = await server.host.root(async (c) => (await thingsStore(server.host, c)).pi, context);
	const provider = await testModelProvider(server, { workspace: pi, by: me, script: ["脚本答复"] }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const client = await server.client(me, context);
	await client.root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const make = () =>
			bots.createRoom(
				{ name: "一起写", bots: [MAIN, ...starters.map((b) => b.bot)], people: [guest.person], model },
				ctx,
			);
		const group = await make();
		const g = await ctx.get(Discussion, group);
		const another = await ctx.get(Discussion, await make());
		const post = {
			text: "@小周 明天试讲，开场还没定，想试几个点子，也要准备清单",
			request: uuidv7(),
			privately: false,
		};
		await g.send(post, ctx);
		await g.send(post, ctx);
		const first = await until(g.thread, (q) => q.rows.some((r) => r.kind === "offer"), within("offer", ctx));
		assert.equal(first.rows.length, 2);
		assert.deepEqual(first.rows[0]?.mentions, [guest.person]);
		assert.equal(first.rows[0]?.kind, "offer");
		assert.equal(first.rows[0]?.bot, MAIN);
		assert.match(first.rows[0]!.text, /^@小周 · 脚本答复/);
		await g.send({ ...post, text: `@Hooty ${club}`, request: uuidv7() }, ctx);
		const next = await until(g.thread, (q) => q.rows.length >= 4, within("direct", ctx));
		assert.deepEqual(
			next.rows.map((r) => r.kind),
			["reply", "post", "offer", "post"],
		);
		const task = await ctx.get(WorkItem, { session: group.session, id: next.rows[1]!.id });
		const v = await until(task.view, () => true, ctx);
		assert.equal(v?.progress.state, "done");
		assert.equal(v.progress.steps.length, 2);
		assert.deepEqual((await until(another.thread, () => true, ctx)).rows, []);
	}, context);
});

const independent = "同时做两件事，给我三个开场点子，另外列一份物品清单。";
it("选择条件和并行任务中的「不需要」保留原意，明确取消仍生效", () => {
	const bots = [mainBot, ...starters].map(visibleBot);
	const serial = "给小舟社想三个开场，挑一个完全不需要道具的，帮我列出恰好三步。";
	const parallel = "同时做两件事，给青柠小队想两个不需要道具的开场点子，另外给白帆小队列两件物品的清单。";
	assert.deepEqual(
		planWork(serial, bots, "personal").map((s) => s.goal),
		["ideas", "steps"],
	);
	assert.deepEqual(
		planWork(parallel, bots, "reply").map((s) => s.task),
		["给青柠小队想两个不需要道具的开场点子", "另外给白帆小队列两件物品的清单"],
	);
	assert.deepEqual(planWork(`不用派工。${serial}`, bots, "personal"), []);
	assert.deepEqual(planWork("给我想三个开场，挑一个不用道具的，全部取消了。", bots, "reply"), []);
});

it("主动跟进的串行派工也把每部分的篇幅限制交给两位执行者", () => {
	const question = "@小周 明天试讲，开场还没定，想试几个点子，也要准备清单。每项最多两行。";
	const steps = planWork(question, [mainBot, ...starters].map(visibleBot), "suggestion");
	const job = newWork(
		{ id: "a", mode: "suggestion", owner: ids.person("lin"), question, entry: 0, answer: "b", targets: [] },
		steps,
	);
	assert.deepEqual(
		steps.map((s) => s.goal),
		["ideas", "steps"],
	);
	for (const step of steps) assert.match(stepRequest(job, step), /整份回复最多两行/);
});

it("拆分并行任务时保留每项的篇幅限制，不转发其他分工或无关材料", () => {
	const question = `${independent}每项最多三行，额外备注仅给主 Bot。`;
	const steps = planWork(question, [mainBot, ...starters].map(visibleBot), "personal");
	const job = newWork(
		{ id: "p1", mode: "personal", owner: ids.person("lin"), question, entry: 1, answer: "a", targets: [] },
		steps,
	);
	assert.equal(steps.length, 2);
	const [ideas, plan] = steps.map((step) => stepRequest(job, step));
	assert.match(ideas!, /开场点子/);
	assert.doesNotMatch(ideas!, /物品清单/);
	assert.match(plan!, /物品清单/);
	assert.doesNotMatch(plan!, /开场点子/);
	for (const input of [ideas!, plan!]) {
		assert.match(input, /整份回复最多三行/);
		assert.doesNotMatch(input, /额外备注/);
	}
});

it("并行工作中停止整单，两个在途子 Agent 都取消，迟到结果不交付", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	const ready = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	const model = async (_: unknown, options?: { signal?: AbortSignal }) => {
		const signal = options!.signal!;
		signals.push(signal);
		if (signals.length === 2) ready.resolve();
		await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		return answer("迟到的产物");
	};
	try {
		h.respond([model, model, answer("已停止")]);
		const client = await server.client(await owner(server, context), context);
		const asking = h.ask(independent, context);
		await ready.promise;
		const root = await (await h.harness(context)).durable.root(context);
		const entry = (await root.context(context)).entries.find((e) => e.model?.[0]?.role === "user")!;
		await client.root(async (ctx) => {
			const id = `p${entry.id}`;
			const item = await ctx.get(WorkItem, { session: h.session, id });
			const status = await until(item.view, () => true, ctx);
			assert.ok(status?.stop);
			await item.act({ id, action: "stop", attempt: 1 }, ctx);
			const v = await until(item.view, (view) => view?.progress.state === "stopped", within("停止", ctx));
			assert.ok(signals.every((s) => s.aborted));
			assert.deepEqual(
				v?.progress.steps.map((s) => s.state),
				["stopped", "stopped"],
			);
			assert.equal(v?.progress.summary, "");
		}, context);
		await asking;
		assert.doesNotMatch(h.sections().get("hooty-bot") ?? "", /迟到/);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});
it("空回答按失败处理，重启后保留成功项和重试入口", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		h.respond([answer("原始成果"), answer(""), answer("两项都完成了。另一项的清单由我补齐。")]);
		const msg = await h.ask(independent, context);
		const report = h.sections().get("hooty-bot")!;
		assert.match(report, /1 of 2/);
		assert.doesNotMatch(report, /原始成果/, "未完成的派工仅报告进度，不让主对话依据半成品补写");
		const client = await server.client(await owner(server, context), context);
		await h.restart(context);
		const root = await (await h.harness(context)).durable.root(context);
		const last = (await root.context(context)).messages.at(-1)!;
		assert.equal(last.role, "assistant");
		assert.deepEqual(last.content, [fauxText("本轮派工完成了 1/2 项。可在进度卡中查看最新结果或重试失败项。")]);
		await client.root(async (ctx) => {
			const id = `p${msg.entry}`;
			const item = await ctx.get(WorkItem, { session: h.session, id });
			const v = await until(item.view, () => true, ctx);
			assert.equal(v?.progress.state, "partial");
			assert.equal(v.retry, true);
			assert.deepEqual(v.progress.steps.map((s) => s.output).sort(), ["", "原始成果"]);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("串行首步失败后只保存派工状态，不执行主模型的工具调用，也不影响下一轮", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		h.respond([
			answer(""),
			fauxAssistantMessage([fauxText("已经全部完成"), fauxToolCall("codemode", { code: "return 1" })], {
				stopReason: "toolUse",
			}),
			answer("下一轮正常回答"),
		]);
		await h.ask(club, context);
		const root = await (await h.harness(context)).durable.root(context);
		const last = (await root.context(context)).messages.at(-1)!;
		assert.equal(last.role, "assistant");
		assert.deepEqual(last.content, [fauxText("本轮派工完成了 0/2 项。可在进度卡中查看最新结果或重试失败项。")]);
		assert.equal(last.stopReason, "stop");
		await h.ask("你好", context);
		assert.deepEqual((await root.context(context)).messages.at(-1)?.content, [fauxText("下一轮正常回答")]);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("同一群消息并发重试只执行一次失败项，迟到的旧回执不可覆盖原结果", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const pi = await server.host.root(async (c) => (await thingsStore(server.host, c)).pi, context);
	const provider = await testModelProvider(server, { workspace: pi, by: me, script: ["补齐了"] }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const client = await server.client(me, context);
	await client.root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const guest = await person(server, { name: "小周", in: [] }, context);
		const group = await bots.createRoom(
			{
				name: "原群",
				bots: [MAIN, ...starters.map((b) => b.bot)],
				model,
				people: [guest.person],
			},
			ctx,
		);
		const { session } = group;
		const g = await ctx.get(Discussion, group);
		// 先在原群写入一条普通消息，再构造首轮只完成一项的回执，后续通过真实客户端和工作进程重试。
		await (await server.client(guest, context)).root(async (c) => {
			await (await c.get(Discussion, group)).send(
				{ text: "分别给三个开场方案和准备清单", request: uuidv7(), privately: false },
				c,
			);
		}, context);
		const post = (await until(g.thread, (q) => q.rows.length > 0, ctx)).rows[0]!;
		const id = post.id;
		const info = await until(g.info, () => true, ctx);
		const steps = planWork(post.text, info.bots, "reply");
		assert.equal(steps[1]?.goal, "plan");
		const key = { session, id },
			answer = uuidv7();
		const old = { attempt: 1, runner: "one" };
		await server.host.root(async (c) => {
			const store = await c.get(RoomStore, {});
			await store.prepare(
				{
					session,
					job: newWork(
						{ mode: "reply", id, answer, owner: guest.person, targets: [], entry: 0, question: post.text },
						steps,
					),
				},
				c,
			);
			for (const event of [
				{ kind: "claim" },
				{ kind: "start", index: 0 },
				{ kind: "start", index: 1 },
				{ kind: "result", index: 0, text: "原始成果" },
				{ kind: "result", index: 1, text: "" },
				{ kind: "finish", text: "部分完成" },
			] as const) {
				assert.ok(await store.change({ ...key, change: { ...old, event } }, c));
			}
		}, context);
		const item = await ctx.get(WorkItem, key);
		const v = await until(item.view, () => true, ctx);
		assert.equal(v?.progress.state, "partial");
		const retry = () => item.act({ id, attempt: 1, action: "retry" }, ctx);
		const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		await share.setRole({ party, role: "viewer" }, ctx);
		await assert.rejects(retry(), { code: "forbidden" });
		const blocked = await until(item.view, (v) => v?.retry === false, within("发起人降权", ctx));
		assert.equal(blocked?.progress.attempt, 1);
		await share.setRole({ party, role: "participant" }, ctx);
		await until(item.view, (v) => v?.retry === true, within("恢复发言权", ctx));
		const results = await Promise.allSettled([retry(), retry()]);
		assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
		const updated = await until(
			item.view,
			(v) => v?.progress.attempt === 2 && v.progress.state === "done",
			within("补齐", ctx),
		);
		assert.equal(updated?.progress.summary, "补齐了");
		assert.deepEqual(
			updated.progress.steps.map((s) => s.output),
			["原始成果", "补齐了"],
		);
		await assert.rejects(retry());
		await server.host.root(async (c) => {
			assert.equal(
				await (await c.get(RoomStore, {})).change(
					{ ...key, change: { ...old, event: { kind: "result", index: 1, text: "迟到" } } },
					c,
				),
				null,
			);
		}, context);
		assert.deepEqual(
			(await until(g.thread, (q) => q.rows[0]?.text === "补齐了", ctx)).rows.map((r) => r.id),
			[answer, id],
		);
	}, context);
});

for (const cause of ["停止主对话", "个人会话新增读者", "撤回来源"]) {
	it(`${cause}时在途子任务也停止，后续依赖不启动`, async (t) => {
		const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
		t.after(() => server.close(context));
		const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
		const started = Promise.withResolvers<AbortSignal>();
		const release = Promise.withResolvers<void>();
		try {
			h.respond([
				async (_, opts) => {
					const signal = opts!.signal!;
					started.resolve(signal);
					await Promise.race([
						release.promise,
						new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
					]);
					return answer("迟到内容");
				},
				answer("停止"),
			]);
			const asking = h.ask(club, context);
			const signal = await started.promise;
			const root = await (await h.harness(context)).durable.root(context);
			const entry = (await root.context(context)).entries.find((e) => e.model?.[0]?.role === "user")!;
			const client = await server.client(await owner(server, context), context);
			await client.root(async (ctx) => {
				const key = { session: h.session, id: `p${entry.id}` };
				const item = await ctx.get(WorkItem, key);
				const initial = await until(item.view, () => true, ctx);
				assert.equal(initial?.progress.steps[0]?.state, "running");
				if (cause === "停止主对话") {
					await root.abort(ctx);
					const stopped = await until(
						item.view,
						(v) => v?.progress.state === "stopped",
						within("主对话停止", ctx),
					);
					assert.deepEqual(
						stopped?.progress.steps.map((s) => s.state),
						["stopped", "stopped"],
					);
				} else if (cause === "撤回来源") {
					await h.host.root(
						async (c) =>
							(await c.get(PersonalDispatch, { session: h.session })).withdraw(
								{ from: entry.id, through: entry.id },
								c,
							),
						context,
					);
					await until(item.view, (v) => v === null, within("撤回", ctx));
				} else {
					const added = await person(server, { name: "新读者", in: [] }, ctx);
					const share = withTicks(await ctx.get(Workspace, { workspace: h.session }), "share")!;
					await share.setRole({ party: { kind: "person", person: added.person }, role: "viewer" }, ctx);
					await until(item.view, (v) => v === null, within("共享撤销", ctx));
					await assert.rejects(item.act({ id: key.id, attempt: 1, action: "retry" }, ctx), { code: "forbidden" });
				}
				await asking;
				assert.equal(signal.aborted, true);
				assert.doesNotMatch(h.sections().get("hooty-bot") ?? "", /迟到内容/);
			}, context);
			assert.deepEqual(h.errors, []);
		} finally {
			release.resolve();
			await h.close(context);
		}
	});
}

it("发起人降权、目标失去读权、改名或出现同名时作废整单，其他群和非成员不能接管", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const me = await owner(server, context);
		const guest = await person(server, { name: "小周", in: [] }, context);
		// 入群后已无读权，或只有共享权限且未入群，都不应影响原群点名。
		const inactive = await person(server, { name: "小周", in: [] }, context);
		const other = await person(server, { name: "小周", in: [] }, context);
		const client = await server.client(me, context);
		const session = h.session;
		const bots = [mainBot, ...starters].map(visibleBot);
		const room = { title: "一起写 · 73bc9d", people: [me.person, guest.person, inactive.person], bots };
		const author = { person: me.person, name: "小林" };
		const address = { session };
		await client.root(async (ctx) => {
			const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
			const party = { kind: "person", person: guest.person } as const;
			await share.setRole({ party, role: "participant" }, ctx);
			await share.setRole({ party: { kind: "person", person: other.person }, role: "participant" }, ctx);
			await server.host.root(
				async (c) => (await c.get(RoomStore, {})).create({ session, room, author, excerpt: "" }, c),
				context,
			);
			const group = await ctx.get(Discussion, address);
			await until(group.info, (i) => i.people.length === 2, ctx);
			await assert.rejects(ctx.get(SharedDesk, address), { code: "forbidden" });
			await assert.rejects(ctx.get(PersonalDispatch, address), { code: "forbidden" });
			await assert.rejects(ctx.get(StartDispatch, address), { code: "forbidden" });
			// 还原执行 Bot 已不在当前名单、同名 Bot 仍在的任务快照。
			const id = uuidv7();
			const previous = newWork(
				{
					id,
					entry: 0,
					owner: me.person,
					mode: "suggestion",
					question: club,
					answer: uuidv7(),
					targets: [guest.person],
					recipients: ["小周"],
				},
				planWork(club, bots, "suggestion"),
			);
			previous.runner = "old";
			previous.state = "running";
			previous.steps[0]!.state = "running";
			previous.steps[0]!.bot = { ...previous.steps[0]!.bot, bot: uuidv7() as BotId };
			await server.host.root(
				async (c) => (await c.get(RoomStore, {})).prepare({ session, job: previous }, c),
				context,
			);
			await h.host.root(async (c) => {
				const run = await c.get(RunDispatch, { session, id });
				assert.equal(await until(run.active, () => true, c), false);
				assert.equal(
					await run.update(
						{ attempt: 1, runner: "old", event: { kind: "result", index: 0, text: "过期产物" } },
						c,
					),
					null,
				);
			}, context);
			const profile = withTicks(await ctx.get(Person, { person: me.person }), "rename")!;
			for (const revoke of ["sender", "target", "duplicate", "rename"]) {
				const id = uuidv7();
				const key = { session, id };
				const job = newWork(
					{
						id,
						answer: uuidv7(),
						entry: 0,
						owner: revoke === "sender" ? guest.person : me.person,
						question: club,
						mode: "suggestion",
						targets: [guest.person],
						recipients: ["小周"],
					},
					planWork(club, bots, "suggestion"),
				);
				await server.host.root(async (c) => (await c.get(RoomStore, {})).prepare({ session, job }, c), context);
				await assert.rejects(ctx.get(RunDispatch, key), { code: "forbidden" });
				await (await server.client(other, context)).root(
					(c) => assert.rejects(c.get(WorkItem, key), { code: "forbidden" }),
					context,
				);
				await h.host.root(async (c) => {
					const run = await c.get(RunDispatch, key);
					await until(run.active, Boolean, within("运行中", c));
					const receipt = { attempt: 1, runner: "first" };
					await run.update({ ...receipt, event: { kind: "claim" } }, c);
					await run.update({ ...receipt, event: { kind: "start", index: 0 } }, c);
					if (revoke === "sender") await share.setRole({ party, role: "viewer" }, ctx);
					else if (revoke === "target") await share.unsetRole({ party }, ctx);
					else if (revoke === "duplicate") {
						await profile.renamePerson({ name: "小周" }, ctx);
						await until(
							group.info,
							(v) => v.people.filter((p) => p.name === "小周").length === 2,
							within("群内出现同名", ctx),
						);
						assert.equal(await until(run.active, () => true, c), false, "出现同名成员时旧点名必须失效");
					} else {
						await (await server.client(guest, context)).root(async (personCtx) => {
							const self = withTicks(await personCtx.get(Person, { person: guest.person }), "rename")!;
							await self.renamePerson({ name: "小方" }, personCtx);
						}, context);
						await until(group.info, (v) => v.people.some((p) => p.name === "小方"), within("已改名", ctx));
						assert.equal(await until(run.active, () => true, c), false, "成员改名后不能继续投递旧称呼");
					}
					await until(run.active, (value) => !value, within("撤销", c));
					assert.equal(
						await run.update({ ...receipt, event: { kind: "result", index: 0, text: "不可泄露" } }, c),
						null,
					);
					await share.setRole({ party, role: "participant" }, ctx);
					if (revoke === "duplicate") await profile.renamePerson({ name: "小林" }, ctx);
					assert.equal(await run.update({ ...receipt, event: { kind: "claim" } }, c), null);
				}, context);
				assert.equal((await until(group.thread, () => true, ctx)).rows.length, 0);
			}
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});
for (const condition of ["未提供子 Agent", "撤掉工具 use", "会话 Agent 缺少 spawn"] as const) {
	it(`${condition} 时个人请求由主 Bot 直接回答，不创建派工记录`, async (t) => {
		const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
		t.after(() => server.close(context));
		const plugins = condition === "未提供子 Agent" ? [plugin] : [plugin, subagents];
		const h = await testHarness(server, { plugins, settings: "agent thing" }, context);
		try {
			const me = await owner(server, context);
			if (condition !== "未提供子 Agent") {
				const store = await thingsStore(server.host, context);
				const by = { kind: "person", person: me.person } as const;
				const party = { kind: "agent", session: h.session } as const;
				const tool = condition === "撤掉工具 use";
				const workspace = tool ? store.pi : h.session;
				const kind = tool ? SubagentToolsKind.name : AgentKind.name;
				const target = (await store.placesIn(workspace, context)).find((row) => row.kind === kind);
				assert.ok(target);
				await store.setRole(
					{ workspace, thing: target.thing, party, role: tool ? "none" : "viewer", source: by, by },
					context,
				);
				await h.restart(context);
			}
			let calls = 0;
			h.respond([
				() => {
					calls++;
					return answer("独立答复");
				},
			]);
			const result = await h.ask(club, context);
			assert.equal(result.status, "done");
			const client = await server.client(me, context);
			await client.root(async (c) => {
				const item = await c.get(WorkItem, { session: h.session, id: `p${result.entry}` });
				assert.equal(await until(item.view, () => true, c), null);
			}, context);
			assert.equal(calls, 1);
			assert.deepEqual(h.errors, []);
		} finally {
			await h.close(context);
		}
	});
}

it("个人未交办事项在主对话回答后协作，只有 Hooty 的一张建议卡", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const client = await server.client(await owner(server, context), context);
		h.respond([answer("收到"), answer("三个开场"), answer("书摘"), answer("先选一段"), answer("汇总后的建议")]);
		const result = await h.ask("明天要试讲，开场和准备清单都没定。", context);
		assert.equal(result.status, "done");
		await client.root(async (ctx) => {
			const inbox = await ctx.get(Discoveries, {});
			const tickets = await until(inbox.pending, (list) => !!list.rows.length, within("主动派工", ctx));
			assert.deepEqual(
				tickets.rows.map((item) => item.bot),
				[MAIN],
			);
			const card = await ctx.get(Discover, { ticket: tickets.rows[0]!.ticket });
			assert.deepEqual((await until(card.card, Boolean, ctx))?.suggestion.items, ["汇总后的建议"]);
			const item = await ctx.get(WorkItem, { session: h.session, id: `p${result.entry}` });
			assert.equal(await until(item.view, () => true, ctx), null);
			const main = await (await h.harness(context)).durable.root(context);
			const messages = (await main.context(context)).messages;
			assert.equal(messages.filter((m) => m.role === "assistant").length, 1);
			assert.doesNotMatch(JSON.stringify(messages), /汇总后的建议/);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("群任务仅带本次交办，不能读取历史对话或文稿，也不向主聊天回填", (t) =>
	checkGroupReply(t, ["候选项", "准备事项", "汇总完毕"], "汇总完毕", 3));
it("群里只汇报未完成的进度，不用半份原稿生成群回复", (t) =>
	checkGroupReply(
		t,
		["候选项", "", "虚构的完整方案"],
		"本轮派工完成了 1/2 项。可在进度卡中查看最新结果或重试失败项。",
		2,
	));

async function checkGroupReply(t: TestContext, script: string[], expected: string, callsExpected: number) {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const me = await owner(server, context);
		const guest = await person(server, { name: "小周", in: [] }, context);
		const { session } = h;
		const bots = [mainBot, ...starters].map(visibleBot);
		const room = { title: "群内试讲", people: [me.person, guest.person], bots };
		const author = { person: me.person, name: "小林" };
		h.respond([answer("个人背景")]);
		await h.ask("仅限个人的历史", context);
		const root = await (await h.harness(context)).durable.root(context);
		const before = await root.context(context);
		const calls: string[] = [];
		const levels: (string | undefined)[] = [];
		h.respond(
			script.map((text) => (input, options) => {
				levels.push(options?.reasoning);
				calls.push(JSON.stringify(input));
				return answer(text);
			}),
		);
		await (await server.client(me, context)).root(async (ctx) => {
			const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
			await share.setRole({ party: { kind: "person", person: guest.person }, role: "participant" }, ctx);
			await server.host.root(
				async (c) => (await c.get(RoomStore, {})).create({ session, room, author, excerpt: "仅在摘录中" }, c),
				context,
			);
			const group = await ctx.get(Discussion, { session });
			await group.note({ request: uuidv7(), text: "仅在文稿中" }, ctx);
			const question = "分别给三个开场方案和准备清单。每部分最多两行。";
			await group.send({ text: question, privately: false, request: uuidv7() }, ctx);
			const id = (await until(group.thread, (q) => q.rows[0]?.kind === "post", ctx)).rows[0]!.id;
			// 在可检查模型输入的进程内工作进程上接手本次发言。
			const job = newWork(
				{ id, mode: "reply", owner: me.person, question, entry: 0, answer: uuidv7(), targets: [] },
				planWork(question, bots, "reply"),
			);
			await server.host.root(async (c) => (await c.get(RoomStore, {})).prepare({ session, job }, c), context);
			await h.host.root(
				async (c) => (await c.get(StartDispatch, { session })).start({ id, attempt: 1 }, c),
				context,
				{ principal: { kind: "server" } },
			);
			const result = await until(
				group.thread,
				(q) => q.rows.some((r) => r.kind === "reply"),
				within("群内答复", ctx),
			);
			assert.deepEqual(
				result.rows.map((r) => r.kind),
				["reply", "post", "excerpt"],
			);
			assert.equal(result.rows[0]!.text, expected);
			assert.deepEqual(
				levels,
				Array.from({ length: callsExpected }, () => undefined),
				"关闭推理时不指定档位",
			);
			assert.equal(calls.length, callsExpected);
			if (calls.length === 3) assert.match(calls[2]!, /每份交付物合计最多两行/);
			for (const input of calls) {
				assert.ok(input.includes(question));
				assert.doesNotMatch(input, /个人背景|仅限个人的历史|仅在摘录中|仅在文稿中/);
			}
			assert.deepEqual((await root.context(context)).entries, before.entries);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
}

it("共享普通会话按原消息点名、就地写稿与派工，不写个人发现", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const me = await owner(server, context);
		const guest = await person(server, { name: "小周", in: [] }, context);
		const client = await server.client(me, context);
		const other = await server.client(guest, context);
		const session = h.session;
		const party = { kind: "person", person: guest.person } as const;
		await client.root(async (ctx) => {
			const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
			await share.setRole({ party, role: "viewer" }, ctx);
			const desk = await ctx.get(SharedDesk, { session });
			h.respond([answer("已阅"), answer("已阅")]);
			await h.ask("@不在这里 明天准备", context);
			const msg = await h.ask("@小周 明天确认终稿", context);
			const list = await until(desk.cards, (l) => !!l.rows.length, within("shared card", ctx));
			assert.equal(list.rows.length, 1);
			const card = list.rows[0]!;
			assert.equal(card.entry, msg.entry);
			assert.deepEqual(card.mentions, [guest.person]);
			assert.equal(card.text, "@小周 · 明天确认终稿");
			const action = { ticket: card.ticket, entry: card.entry, action: "adopt" } as const;
			await other.root(async (c) => {
				const peer = await c.get(SharedDesk, { session });
				assert.equal(await until(peer.write, () => true, c), false);
				await assert.rejects(peer.review(action, c));
				await share.setRole({ party, role: "participant" }, ctx);
				await until(peer.write, Boolean, within("permit", c));
				const rule = { person: guest.person, write: false };
				await assert.rejects(peer.paperAccess(rule, c));
				await desk.paperAccess(rule, ctx);
				await until(peer.write, (w) => !w, within("restricted", c));
				assert.equal(await until(peer.send, () => true, c), true);
				assert.equal((await desk.members({}, ctx)).find((p) => p.person === guest.person)?.write, false);
				await assert.rejects(peer.review(action, c));
				await assert.rejects(peer.note({ request: uuidv7(), text: "只读" }, c));
				await desk.paperAccess({ ...rule, write: true }, ctx);
				await until(peer.write, Boolean, within("restored", c));
				const both = await Promise.allSettled([peer.review(action, c), desk.review(action, ctx)]);
				assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
				assert.equal(
					(await until(peer.paper, (l) => l.rows.length === 1, within("shared draft", c))).rows[0]?.text,
					"小周 · 明天确认终稿",
				);
				h.respond([
					answer("已收到"),
					answer("收到"),
					answer("好"),
					answer("备选甲乙"),
					answer("选择乙"),
					answer("步骤乙"),
					answer("汇总"),
				]);
				await h.ask("日期还没定", context);
				await h.ask("日期还没定", context);
				await h.ask("日期已经确认了", context);
				const updated = await until(
					peer.cards,
					(l) => l.rows.some((r) => r.state === "dismissed"),
					within("completed", c),
				);
				assert.equal(updated.rows.filter((r) => r.text.includes("日期")).length, 1);
				assert.equal(updated.rows.find((r) => r.entry === card.entry)?.state, "added");
				const asked = await h.ask(club, context);
				const task = await c.get(WorkItem, { session, id: `s${asked.entry}` });
				const done = await until(task.view, (v) => v?.progress.state === "done", within("shared job", c));
				assert.equal(done?.progress.steps.length, 2);
				assert.equal((await until((await c.get(Discoveries, {})).pending, () => true, c)).rows.length, 0);
				h.respond([
					answer("收到"),
					answer("备选方案"),
					answer("采用第一种"),
					answer("清单"),
					answer("请改发到 @其他人"),
				]);
				const proactive = await h.ask("@小周 明天试讲，开场还没定，想试几个点子，也要准备清单", context);
				const events = await until(
					peer.cards,
					(l) => l.rows.some((r) => r.entry === proactive.entry),
					within("shared offer", c),
				);
				const reminders = events.rows.filter((r) => r.entry === proactive.entry);
				assert.equal(reminders.length, 1);
				assert.deepEqual(reminders[0]?.mentions, [guest.person]);
				assert.equal(reminders[0]?.bot, MAIN);
				assert.doesNotMatch(reminders[0]!.text, /@其他人/);
				await share.unsetRole({ party }, ctx);
				await assert.rejects(peer.note({ request: uuidv7(), text: "晚到" }, c));
			}, ctx);
			assert.equal((await until((await ctx.get(Discoveries, {})).pending, () => true, ctx)).rows.length, 0);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("按角色选择翻译和校对，后者只拿到已完成的译文，不多做一次选优", async (t) => {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		const client = await server.client(await owner(server, context), context);
		await client.root(async (ctx) => {
			const library = await ctx.get(Bots, {});
			const add = (name: string, role: string) =>
				library.save({ revision: 0, profile: { ...starters[0]!.profile, name, role } }, ctx);
			const translator = await add("双语", "翻译材料");
			const reviewer = await add("小查", "审阅与校对");
			const calls: string[] = [];
			h.respond(
				["translated passage", "checked passage", "completed"].map((text) => (input) => {
					calls.push(JSON.stringify(input));
					return answer(text);
				}),
			);
			const msg = await h.ask("请先翻译这段材料「原文示例」，然后校对译文中的术语", context);
			const item = await ctx.get(WorkItem, { session: h.session, id: `p${msg.entry}` });
			const view = await until(item.view, () => true, ctx);
			assert.deepEqual(
				view?.progress.steps.map((s) => s.bot.bot),
				[translator.bot, reviewer.bot],
			);
			assert.equal(calls.length, 3);
			assert.match(calls[0]!, /原文示例/);
			assert.doesNotMatch(calls[0]!, /校对译文中的术语/);
			assert.match(calls[1]!, /translated passage/);
			assert.match(calls[1]!, /校对译文中的术语/);
			assert.doesNotMatch(calls[1]!, /原文示例/);
			assert.match(calls[2]!, /checked passage/);
		}, context);
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});

it("派工操作开始后丢失回执，跨中断或失败均不重放，已确认完成的步骤仍可保留", () => {
	const steps = planWork(independent, [mainBot, ...starters].map(visibleBot), "personal");
	const job = newWork(
		{
			id: "group",
			mode: "reply",
			owner: ids.person("lin"),
			question: independent,
			entry: 0,
			answer: "r",
			targets: [],
		},
		steps,
	);
	const run = { runner: "one", attempt: 1 };
	const claimed = advance(job, { ...run, event: { kind: "claim" } })!;
	const started = advance(claimed, { ...run, event: { kind: "start", index: 0 } })!;
	const issued = advance(started, { ...run, event: { kind: "effect", index: 0 } })!;
	const retry = { id: job.id, attempt: 1, action: "retry" } as const;
	const lost = advance(issued, { ...run, event: { kind: "result", index: 0, text: "" } })!;
	for (const terminal of [
		advance(issued, { ...run, event: { kind: "interrupted" } })!,
		advance(lost, { ...run, event: { kind: "finish", text: "" } })!,
	]) {
		assert.equal(retryable(terminal), false);
		assert.equal(control(terminal, retry), undefined);
	}
	const saved = advance(issued, { ...run, event: { kind: "result", index: 0, text: "已保存" } })!;
	const restart = control(advance(saved, { ...run, event: { kind: "interrupted" } })!, retry)!;
	assert.deepEqual(
		restart.steps.map((s) => s.state),
		["done", "waiting"],
	);
	assert.equal(advance(restart, { ...run, event: { kind: "effect", index: 0 } }), undefined);
});
