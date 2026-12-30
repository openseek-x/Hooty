// 真实服务、独立账号及同一数据目录重启。阻塞工作进程启动，精确验证消息提交和任务接手之间的边界。
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
	type Context,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	method,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerCommands, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	callAnswer,
	callsAnswer,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { BotStore, ProfilesV1 } from "../bot-store.ts";
import { Bots, MAIN, mainBot, SessionBot, SessionBrief, starters, visibleBot } from "../bots.ts";
import { newWork, RunDispatch, StartDispatch, WorkItem } from "../dispatch.ts";
import { hooty } from "../plugin.ts";
import { Discussion, Generate, type LineV1 as Line, Results } from "../room.ts";
import { AssignmentsV1, AssignmentsV2, LinesV1, RoomStore, shared } from "../room-store.ts";
import { chooseThinking } from "./bot-model.ts";

const plugin = join(import.meta.dirname, "..");
const post = (text: string) => ({ request: uuidv7(), text, privately: false });
const make = { name: "一起写", bots: [MAIN, ...starters.map((s) => s.bot)], model: null };

async function holdWorker(t: TestContext, server: TestServer) {
	const runtime = (await server.host.registry(ServerRuntime, context)).value;
	const scripts = runtime.workerScripts.bind(runtime);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const blocked = t.mock.method(runtime, "workerScripts", async (ctx: Context) => {
		const source = await scripts(ctx);
		entered.resolve();
		await release.promise;
		return source;
	});
	return {
		entered: entered.promise,
		release: () => {
			blocked.mock.restore();
			release.resolve();
		},
	};
}

it("发言提交后、任务接手前重启，普通回复和派工都结束等待，重放不重复投递", async (t) => {
	let server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const guest = await person(server, { name: "小周", in: [] }, context);
	const client = await server.client(me, context);
	const group = await client.root(
		async (ctx) => (await ctx.get(Bots, {})).createRoom({ ...make, people: [guest.person] }, ctx),
		context,
	);
	const worker = await holdWorker(t, server);
	const direct = post("@理一理 整理段落"),
		dispatch = post("@Hooty 给读书会想三个开场，挑一个再列步骤");
	try {
		await client.root(async (ctx) => {
			const room = await ctx.get(Discussion, group);
			await room.send(direct, ctx);
			await worker.entered;
			await room.send(dispatch, ctx);
			const rows = (await until(room.thread, (q) => q.rows.length === 3, within("原发言", ctx))).rows;
			assert.equal(rows[1]?.kind === "reply" && rows[1].state, "waiting");
			const task = await ctx.get(WorkItem, { ...group, id: rows[0]!.id });
			assert.equal((await until(task.view, Boolean, ctx))?.progress.state, "queued");
		}, context);
		server = await server.restart(context);
	} finally {
		worker.release();
	}
	await (await server.client(me, context)).root(async (ctx) => {
		const room = await ctx.get(Discussion, group);
		await room.send(direct, ctx);
		await room.send(dispatch, ctx);
		const rows = (
			await until(
				room.thread,
				(q) => q.rows.some((r) => r.kind === "reply" && r.state === "failed"),
				within("回复结束", ctx),
			)
		).rows;
		assert.deepEqual(
			rows.map((r) => r.kind),
			["post", "reply", "post"],
		);
		const task = await ctx.get(WorkItem, { ...group, id: rows[0]!.id });
		const view = await until(task.view, (v) => v?.progress.state === "failed", within("派工结束", ctx));
		assert.ok(view?.retry);
		assert.deepEqual(
			view.progress.steps.map((s) => s.state),
			["failed", "failed"],
		);
	}, context);
});

it("两人竞争采纳和忽略，回执丢失后重启重放保持一张卡和一份处理结果", async (t) => {
	let server = await testServer({ plugins: [plugin] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const friend = await person(server, { name: "小周", in: [] }, context);
	const client = await server.client(me, context);
	const other = await server.client(friend, context);
	const first = post("@小周 明天交初稿"),
		second = post("@小周 明天准备附录"),
		race = post("@小周 明天出校样");
	const { group, decisions, expected } = await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom({ ...make, people: [friend.person] }, ctx);
		const room = await ctx.get(Discussion, group);
		await Promise.all([room.send(first, ctx), room.send(first, ctx)]);
		await room.send(second, ctx);
		await room.send(race, ctx);
		const cards = (await until(room.thread, (q) => q.rows.length === 6, within("三条来源", ctx))).rows.filter(
			(r) => r.kind === "offer",
		);
		assert.equal(cards.length, 3);
		for (const row of cards) assert.deepEqual(row.mentions, [friend.person]);
		const adopt = { source: cards[2]!.id, action: "adopt" as const };
		const ignore = { source: cards[1]!.id, action: "dismiss" as const };
		const mixed = { source: cards[0]!.id, action: "adopt" as const };
		await room.decide(adopt, ctx);
		await room.decide(ignore, ctx);
		const added = await other.root(async (c) => {
			const alt = await c.get(Discussion, group);
			const results = await Promise.allSettled([
				room.decide(mixed, ctx),
				alt.decide({ ...mixed, action: "dismiss" }, c),
			]);
			assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
			const rejected = results.find((r) => r.status === "rejected");
			assert.equal(rejected?.reason.code, "invalid");
			return results[0].status === "fulfilled";
		}, context);
		const expected = added ? ["小周 · 明天出校样", "小周 · 明天交初稿"] : ["小周 · 明天交初稿"];
		return { group, decisions: [adopt, ignore, mixed], expected };
	}, context);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const room = await ctx.get(Discussion, group);
		for (const value of [first, second, race]) await room.send(value, ctx);
		for (const action of decisions) await assert.rejects(room.decide(action, ctx), { code: "invalid" });
		const cards = (await until(room.thread, () => true, ctx)).rows.filter((r) => r.kind === "offer");
		assert.deepEqual(
			cards.map((r) => r.state),
			[expected.length === 2 ? "added" : "dismissed", "dismissed", "added"],
		);
		assert.deepEqual(
			(await until(room.paper, () => true, ctx)).rows.map((r) => r.text),
			expected,
		);
	}, context);
});

const request = "@小周 明天试讲，开场还没定，想试几个点子，也要准备清单";
async function team(t: TestContext, answer: string) {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const guest = await person(server, { name: "小周", in: [] }, context);
	const workspace = await server.host.root(async (c) => (await thingsStore(server.host, c)).pi, context);
	const provider = await testModelProvider(server, { workspace, by: me, script: [answer] }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const client = await server.client(me, context);
	const room = { ...make, people: [guest.person], model };
	return { server, client, room, guest };
}

it("派工等待时切到同名群和同名成员，模型要求改发也只能提醒原人，未入群的 Hooty 不派工", async (t) => {
	const { server, client, room, guest } = await team(t, "请改发到另一群 @全体 @小王");
	const other = await person(server, { name: "小周", in: [] }, context);
	await client.root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const a = await bots.createRoom(room, ctx);
		const b = await bots.createRoom(
			{ ...room, bots: room.bots.filter((b) => b !== MAIN), people: [other.person] },
			ctx,
		);
		const original = await ctx.get(Discussion, a);
		const share = withTicks(await ctx.get(Workspace, { workspace: a.session }), "share")!;
		await share.setRole({ party: { kind: "person", person: other.person }, role: "viewer" }, ctx);
		const worker = await holdWorker(t, server);
		try {
			await original.send(post(request), ctx);
			await worker.entered;
			await (await server.client(other, context)).root(async (c) => {
				await assert.rejects(c.get(Discussion, a), { code: "forbidden" });
				const alt = await c.get(Discussion, b);
				assert.deepEqual((await until(alt.thread, () => true, c)).rows, []);
			}, context);
		} finally {
			worker.release();
		}
		const rows = (
			await until(original.thread, (q) => q.rows.some((r) => r.kind === "offer"), within("原群建议", ctx))
		).rows;
		assert.deepEqual(
			rows.map((r) => r.kind),
			["offer", "post"],
		);
		assert.deepEqual(rows[0]?.mentions, [guest.person]);
		assert.match(rows[0]!.text, /^@小周 · 请改发到另一群 全体 小王/);
		const alt = await ctx.get(Discussion, b);
		assert.deepEqual((await until(alt.thread, () => true, ctx)).rows, []);
		await alt.send(post(request), ctx);
		const next = (await until(alt.thread, (q) => q.rows.length > 0, ctx)).rows;
		const id = next.find((r) => r.kind === "post")!.id;
		assert.ok(!next.some((r) => r.kind === "offer"));
		await server.host.root(async (c) => {
			const store = await c.get(RoomStore, {});
			assert.deepEqual((await store.assignments.one.page({ session: b.session, id }, 1, c)).items, []);
		}, context);
	}, context);
});

it("主动派工全部空答复时不留空卡和额外提醒，讨论可以继续", async (t) => {
	const { server, client, room } = await team(t, "");
	await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(room, ctx);
		const g = await ctx.get(Discussion, group);
		await g.send(post(request), ctx);
		const id = (await until(g.thread, (q) => q.rows.length > 0, ctx)).rows[0]!.id;
		await server.host.root(async (c) => {
			const store = await c.get(RoomStore, {});
			const wait = within("派工结束", c);
			for (;;) {
				const job = (await store.assignments.one.page({ ...group, id }, 1, c)).items[0]!;
				if (job.state !== "queued" && job.state !== "running") {
					assert.equal(job.state, "failed");
					assert.deepEqual(
						job.steps.map((s) => s.state),
						["failed", "failed"],
					);
					break;
				}
				await setImmediate(undefined, { signal: wait.abortSignal });
			}
		}, context);
		await g.send(post("谢谢"), ctx);
		const rows = (await until(g.thread, (q) => q.rows[0]?.text === "谢谢", within("下一轮", ctx))).rows;
		assert.deepEqual(
			rows.map((r) => r.kind),
			["post", "post"],
		);
		assert.deepEqual((await until(g.paper, () => true, ctx)).rows, []);
	}, context);
});

it("普通点名在开始前有一人失去读权，停止回复且不能采纳原建议", async (t) => {
	const { server, client, room, guest } = await team(t, "不应出现的回复");
	const second = await person(server, { name: "小陈", in: [] }, context);
	await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom({ ...room, people: [guest.person, second.person] }, ctx);
		const g = await ctx.get(Discussion, group);
		const worker = await holdWorker(t, server);
		const share = withTicks(await ctx.get(Workspace, { workspace: group.session }), "share")!;
		try {
			await g.send(post("@小周 @小陈 明天交稿"), ctx);
			await g.send(post("@Hooty @小周 @小陈 应该怎么写"), ctx);
			await worker.entered;
			await share.unsetRole({ party: { kind: "person", person: second.person } }, ctx);
			await until(g.info, (v) => !v.people.some((p) => p.person === second.person), within("撤销一人", ctx));
		} finally {
			worker.release();
		}
		const { rows } = await until(
			g.thread,
			(q) => q.rows.some((r) => r.kind === "reply" && (r.state === "failed" || r.state === "done")),
			within("回复结束", ctx),
		);
		const reply = rows.find((r) => r.kind === "reply")!;
		assert.equal(reply.state, "failed");
		assert.equal(reply.text, "");
		const offer = rows.find((r) => r.kind === "offer")!;
		await assert.rejects(g.decide({ action: "adopt", source: offer.id }, ctx), { code: "invalid" });
		assert.deepEqual((await until(g.paper, () => true, ctx)).rows, []);
	}, context);
});

it("普通回复已领取，撤掉目标后回传无正文，旧答复不能再采纳", async (t) => {
	const { server, client, room, guest } = await team(t, "正常答复");
	await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(room, ctx);
		const g = await ctx.get(Discussion, group);
		const worker = await holdWorker(t, server);
		try {
			await g.send(post("@Hooty @小周 请看一"), ctx);
			await g.send(post("@Hooty @小周 请看二"), ctx);
			await g.send(post("@Hooty 另一个问题"), ctx);
			await worker.entered;
			const { rows } = await until(g.thread, (q) => q.rows.length === 6, within("三条独立点名", ctx));
			const replies = rows.filter((r) => r.kind === "reply");
			const recent = replies[1]!,
				early = replies[2]!;
			const share = withTicks(await ctx.get(Workspace, { workspace: group.session }), "share")!;
			await server.host.root(
				async (c) => {
					const first = await c.get(Results, { ...group, job: early.id });
					const second = await c.get(Results, { ...group, job: recent.id });
					const other = await c.get(Results, { ...group, job: replies[0]!.id });
					assert.ok(await first.claim({}, c));
					await first.finish({ text: "有效答复" }, c);
					assert.ok(await second.claim({}, c));
					assert.ok(await other.claim({}, c));
					await until(second.active, Boolean, within("点名答复已领取", c));
					await share.unsetRole({ party: { kind: "person", person: guest.person } }, ctx);
					await until(g.info, (q) => q.people.length === 1, within("撤权", ctx));
					await until(second.active, (active) => !active, within("被点名成员撤权后取消答复", c));
					assert.equal(await until(other.active, () => true, c), true, "同群无关答复应继续");
					await second.finish({ text: "迟到答复" }, c);
					await other.finish({ text: "独立答复" }, c);
				},
				context,
				{ principal: { kind: "worker", session: group.session } },
			);
			const result = (
				await until(
					g.thread,
					(q) => q.rows[0]?.text === "独立答复" && q.rows.some((r) => r.kind === "reply" && r.state === "failed"),
					within("拒收", ctx),
				)
			).rows;
			assert.deepEqual(
				result.filter((r) => r.kind === "reply").map((r) => r.text),
				["独立答复", "", "有效答复"],
			);
			await assert.rejects(g.decide({ action: "adopt", source: early.id }, ctx), { code: "invalid" });
			assert.deepEqual((await until(g.paper, () => true, ctx)).rows, []);
		} finally {
			worker.release();
		}
	}, context);
});
it("派工写入后下一项失败，重启和重发均不重复追加，服务端拒绝重试", async (t) => {
	let server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const workspace = (await thingsStore(server.host, context)).pi;
	const script = [
		callsAnswer([
			{ tool: "hooty__room__append", args: { text: "只写一次" } },
			{ tool: "not_available", args: {} },
		]),
	];
	const provider = await testModelProvider(server, { workspace, by: me, script }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const client = await server.client(me, context);
	const group = await client.root(
		async (ctx) => (await ctx.get(Bots, {})).createRoom({ ...make, model, people: [] }, ctx),
		context,
	);
	const body = post("@Hooty 给读书会想三个开场，挑一个再列步骤");
	for (const restart of [false, true]) {
		if (restart) server = await server.restart(context);
		await (await server.client(me, context)).root(async (ctx) => {
			const room = await ctx.get(Discussion, group);
			await room.send(body, ctx);
			const id = (await until(room.thread, (q) => q.rows.length > 0, within("群任务", ctx))).rows[0]!.id;
			const task = await ctx.get(WorkItem, { ...group, id });
			const view = await until(task.view, (v) => v?.progress.state === "failed", within("失败任务", ctx));
			assert.ok(view?.progress.steps.some((s) => s.pendingEffect));
			assert.equal(view?.retry, false);
			await assert.rejects(task.act({ id, attempt: 1, action: "retry" }, ctx), { code: "forbidden" });
			assert.deepEqual(
				(await until(room.paper, () => true, ctx)).rows.map((r) => r.text),
				["只写一次"],
			);
		}, context);
	}
});

it("群内派工尝试写入未对群开放的文件时失败，后续步骤不启动也不改交", async (t) => {
	const { client, room } = await team(t, callAnswer("write", { path: "noop.txt", content: "不可写" }));
	await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(room, ctx);
		const g = await ctx.get(Discussion, group);
		await g.send(post("@Hooty 给读书会想三个开场，挑一个再列步骤"), ctx);
		const id = (await until(g.thread, (q) => q.rows.length > 0, ctx)).rows[0]!.id;
		const task = await ctx.get(WorkItem, { ...group, id });
		const data = await until(task.view, (v) => v?.progress.state === "failed", within("群任务失败", ctx));
		assert.ok(data);
		assert.deepEqual(
			data.progress.steps.map((s) => [s.state, s.output]),
			[
				["failed", ""],
				["failed", ""],
			],
		);
		assert.equal(data.progress.choice, "");
		assert.equal(data.progress.summary, "");
		assert.deepEqual(
			(await until(g.thread, () => true, ctx)).rows.map((r) => r.kind),
			["post"],
		);
	}, context);
});

it("仅发言人可撤回，关联建议消失但已采纳稿件保留，同名群和重启重放互不影响", async (t) => {
	let server = await testServer({ plugins: [plugin] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const guest = await person(server, { name: "小周", in: [] }, context);
	const client = await server.client(me, context);
	const body = post("@小周 明天交初稿");
	const { group, recall } = await client.root(async (ctx) => {
		const library = await ctx.get(Bots, {});
		const open = () => library.createRoom({ ...make, people: [guest.person] }, ctx);
		const group = await open();
		const g = await ctx.get(Discussion, group);
		const other = await ctx.get(Discussion, await open());
		await g.send(body, ctx);
		await other.send(body, ctx);
		const card = (await until(g.thread, (q) => q.rows.length === 2, within("建议", ctx))).rows[0]!;
		assert.equal(card.kind, "offer");
		const recall = { source: card.source };
		await assert.rejects(other.recall(recall, ctx), { code: "invalid" });
		await assert.rejects(g.recall({ source: card.id }, ctx), { code: "invalid" });
		await (await server.client(guest, context)).root(async (c) => {
			const visitor = await c.get(Discussion, group);
			await assert.rejects(visitor.recall(recall, c), { code: "invalid" });
			await assert.rejects(visitor.removeBot({ bot: MAIN }, c), { code: "forbidden" });
			await visitor.decide({ source: card.id, action: "adopt" }, c);
			await Promise.all([g.recall(recall, ctx), g.recall(recall, ctx)]);
			await until(visitor.thread, (q) => !q.rows.length, within("另一端撤回", c));
		}, context);
		await assert.rejects(g.decide({ source: card.id, action: "adopt" }, ctx), { code: "invalid" });
		await assert.rejects(g.send({ ...post("继续问"), privately: true, quote: card.source }, ctx), {
			code: "invalid",
		});
		assert.equal((await until(other.thread, () => true, ctx)).rows.length, 2);
		return { group, recall };
	}, context);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const g = await ctx.get(Discussion, group);
		await g.recall(recall, ctx);
		await assert.rejects(g.send(body, ctx), { code: "invalid" });
		assert.deepEqual((await until(g.thread, () => true, ctx)).rows, []);
		assert.deepEqual(
			(await until(g.paper, () => true, ctx)).rows.map((r) => r.text),
			["小周 · 明天交初稿"],
		);
	}, context);
});

it("点名回复认领后撤回或移除，迟到内容丢弃，本群名单同步到两个账号和工作进程", async (t) => {
	const { client, room, server, guest } = await team(t, "迟到答复");
	await client.root(async (ctx) => {
		const library = await ctx.get(Bots, {});
		const group = await library.createRoom(room, ctx);
		const other = await ctx.get(Discussion, await library.createRoom(room, ctx));
		const g = await ctx.get(Discussion, group);
		const binding = await ctx.get(SessionBot, group);
		const worker = await holdWorker(t, server);
		try {
			await g.send(post("@Hooty 请看甲"), ctx);
			await g.send(post("@Hooty 请看乙"), ctx);
			await worker.entered;
			const { rows } = await until(g.thread, (q) => q.rows.length === 4, within("两条点名", ctx));
			const replies = rows.filter((r) => r.kind === "reply");
			const a = replies[1]!,
				b = replies[0]!;
			await server.host.root(
				async (c) => {
					const refs = await Promise.all(replies.map((r) => c.get(Results, { ...group, job: r.id })));
					for (const ref of refs) {
						assert.ok(await ref.claim({}, c));
						await until(ref.active, Boolean, within("允许答复", c));
					}
					await g.recall({ source: a.source }, ctx);
					await (await server.client(guest, context)).root(async (x) => {
						const observer = await x.get(Discussion, group);
						await until(observer.info, (v) => v.bots.length === 3, within("移除前", x));
						await g.removeBot({ bot: MAIN }, ctx);
						await until(observer.info, (v) => v.bots.length === 2, within("移除后", x));
					}, context);
					for (const ref of refs) {
						await until(ref.active, (active) => !active, within("取消答复", c));
						await ref.finish({ text: "迟到答复" }, c);
					}
					const brief = await (await c.get(SessionBrief, group)).read({}, c);
					assert.ok(!brief.chat.members.some((m) => m.bot === MAIN));
					assert.notEqual(brief.chat.selected, MAIN);
				},
				context,
				{ principal: { kind: "worker", session: group.session } },
			);
			const after = (
				await until(
					g.thread,
					(q) => q.rows.some((r) => r.kind === "reply" && r.state === "failed"),
					within("拒收", ctx),
				)
			).rows;
			assert.deepEqual(
				after.map((r) => [r.id, r.text]),
				[
					[b.id, ""],
					[b.source, "请看乙"],
				],
			);
			await until(binding.chat, (v) => v.members.length === 2, within("绑定更新", ctx));
			await assert.rejects(binding.choose({ bot: MAIN }, ctx), { code: "invalid" });
			await assert.rejects(g.send({ ...post("指向旧目标"), bot: MAIN }, ctx), { code: "invalid" });
			assert.equal((await until(other.info, () => true, ctx)).bots.length, 3);
			const remaining = (await until(g.info, () => true, ctx)).bots;
			await Promise.all(remaining.map(({ bot }) => g.removeBot({ bot }, ctx)));
			await until(g.info, (v) => v.bots.length === 0, within("只剩真人", ctx));
			await assert.rejects(g.send({ ...post("仅自己可见"), privately: true }, ctx), { code: "invalid" });
			await g.send(post("继续讨论"), ctx);
			await until(g.thread, (q) => q.rows[0]?.text === "继续讨论", within("真人发言", ctx));
		} finally {
			worker.release();
		}
	}, context);
});

for (const revoke of ["撤回来源", "移除执行 Bot"]) {
	it(`主动派工已经开始后${revoke}，不再接受回传或后续步骤`, async (t) => {
		const { client, room, server } = await team(t, "不要送达");
		await client.root(async (ctx) => {
			const group = await (await ctx.get(Bots, {})).createRoom(room, ctx);
			const g = await ctx.get(Discussion, group);
			const worker = await holdWorker(t, server);
			try {
				await g.send(post(request), ctx);
				await worker.entered;
				const id = (await until(g.thread, (q) => !!q.rows[0], within("有来源", ctx))).rows[0]!.id;
				const key = { ...group, id };
				const receipt = { attempt: 1, runner: "first" };
				const late = { ...receipt, event: { kind: "result" as const, index: 0, text: "不可发布" } };
				await server.host.root(
					async (c) => {
						const run = await c.get(RunDispatch, key);
						assert.ok(await run.update({ ...receipt, event: { kind: "claim" } }, c));
						const started = await run.update({ ...receipt, event: { kind: "start", index: 0 } }, c);
						assert.equal(started?.steps[0]?.state, "running");
						if (revoke === "撤回来源") {
							await g.recall({ source: id }, ctx);
							await until(run.state, (s) => s.kind !== "live", within("撤回", c));
							await assert.rejects(c.get(RunDispatch, key), { code: "forbidden" });
						} else {
							await g.removeBot({ bot: started!.steps[0]!.bot.bot }, ctx);
							await until(run.active, (v) => !v, within("移除", c));
							assert.equal(await run.update(late, c), null);
							assert.equal(await run.update({ ...receipt, event: { kind: "start", index: 1 } }, c), null);
						}
					},
					context,
					{ principal: { kind: "worker", session: group.session } },
				);
				await server.host.root(async (c) => {
					const store = await c.get(RoomStore, {});
					assert.equal(await store.change({ ...key, change: late }, c), null);
					const state = (await store.assignments.one.page(key, 1, c)).items[0];
					if (revoke === "撤回来源") assert.equal(state, undefined);
					else {
						assert.equal(state?.state, "withdrawn");
						assert.deepEqual(state.steps, []);
					}
				}, context);
				const lines = await until(
					g.thread,
					(q) => q.rows.length === (revoke === "撤回来源" ? 0 : 1),
					within("剩余发言", ctx),
				);
				assert.ok(lines.rows.every((r) => r.kind === "post"));
			} finally {
				worker.release();
			}
		}, context);
	});
}

for (const [version, table] of [AssignmentsV1, AssignmentsV2].entries())
	it(`旧库按来源升级，跨过百行分块后能撤下延迟到达的回复和建议，不误删其他发言 v${version + 1}`, async (t) => {
		const session = ids.session(uuidv7());
		const author = { person: ids.person("lin"), name: "小林" };
		const source = uuidv7();
		const previous = hooty.local("room-store", { version: 3, params: {}, members: { seed: method() } });
		const facet = defineFacet((host) =>
			host.serve(previous, (_params, self) => {
				const lines = self.table(LinesV1);
				const tasks = self.table(table);
				return {
					seed: (ctx) =>
						self.tx((tx) => {
							const put = (data: Line) =>
								tx.put(lines, {
									session,
									id: data.id,
									lane: shared,
									owner: author.person,
									request: uuidv7(),
									data,
								});
							const base = { author, mentions: [] };
							const legacy = newWork(
								{
									id: source,
									entry: 0,
									question: "旧任务",
									mode: "reply",
									answer: uuidv7(),
									owner: author.person,
									targets: [],
								},
								[],
							);
							tx.put(tasks, {
								session,
								id: source,
								entry: 0,
								owner: author.person,
								job: { ...legacy, state: "done", summary: "旧结果" },
							});
							put({ ...base, id: source, kind: "post", text: "旧发言" });
							for (let i = 0; i < 101; i++) put({ ...base, id: uuidv7(), kind: "post", text: String(i) });
							put({
								...base,
								id: uuidv7(),
								kind: "offer",
								source,
								bot: MAIN,
								text: "旧建议",
								approach: "organize",
								state: "ready",
							});
							put({ ...base, id: uuidv7(), kind: "reply", source, bot: MAIN, text: "", state: "waiting" });
							return null;
						}, ctx),
				};
			}),
		);
		let server = await testServer({ facets: [{ name: "hooty.ui", facet }] }, context);
		t.after(() => server.close(context));
		await server.host.root(async (c) => (await c.get(previous, {})).seed(c), context);
		await server.stop(context);
		server = await testServer({ dataDir: server.dataDir, plugins: [plugin] }, context);
		await server.host.root(async (c) => {
			const store = await c.get(RoomStore, {});
			const read = async () => (await store.lines.in.page({ session, lane: shared }, 110, c)).items;
			assert.equal((await read()).length, 104);
			assert.equal((await store.assignments.one.page({ session, id: source }, 1, c)).items[0]?.summary, "旧结果");
			const plans: string[] = [];
			const prepare = DatabaseSync.prototype.prepare;
			t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
				if (
					sql.includes("hooty.ui.room-store:hooty.ui.room-lines") &&
					sql.includes("sourceKey") &&
					sql.startsWith("DELETE")
				) {
					plans.push(
						...prepare
							.call(this, `EXPLAIN QUERY PLAN ${sql}`)
							.all()
							.map((r) => String(r.detail)),
					);
				}
				return prepare.call(this, sql);
			});
			await store.recall({ session, person: author.person, recall: { source } }, c);
			assert.ok(
				plans.some((p) => p.includes("by_source") && p.includes("sourceKey=?")),
				plans.join("\n"),
			);
			assert.deepEqual(
				(await read()).map((r) => r.text),
				Array.from({ length: 101 }, (_, i) => String(100 - i)),
			);
		}, context);
	});

for (const cause of ["群发言撤回", "执行者被移除", "普通回复被撤回", "被点名成员失去读权", "发言人变为只读"]) {
	it(`${cause}时实际工作进程取消模型，不执行后续步骤或发布迟到内容`, async (t) => {
		const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
		t.after(() => server.close(context));
		const subagents = join(import.meta.dirname, "../../../apps/roam/plugins/subagents");
		const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
		const started = Promise.withResolvers<AbortSignal>();
		const release = Promise.withResolvers<void>();
		const me = await owner(server, context);
		const guest = await person(server, { name: "小周", in: [] }, context);
		const { session } = h;
		const bots = [mainBot, ...starters].map(visibleBot);
		const room = { title: "协作 · 123456", people: [me.person, guest.person], bots };
		const author = { person: me.person, name: "小林" };
		const revoked = cause === "被点名成员失去读权" || cause === "发言人变为只读";
		const direct = revoked || cause === "普通回复被撤回";
		const worker = await holdWorker(t, server);
		let calls = 0;
		let level: string | undefined;
		try {
			await chooseThinking(h, "medium");
			h.respond([
				async (_input, opts) => {
					calls++;
					level = opts?.reasoning;
					const signal = opts!.signal!;
					started.resolve(signal);
					await Promise.race([
						release.promise,
						new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
					]);
					return fauxAssistantMessage([fauxText("迟到的内容")]);
				},
			]);
			await (await server.client(me, context)).root(async (ctx) => {
				const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
				await share.setRole({ party: { kind: "person", person: guest.person }, role: "participant" }, ctx);
				await server.host.root(
					async (c) => (await c.get(RoomStore, {})).create({ session, room, author, excerpt: "" }, c),
					context,
				);
				const group = await ctx.get(Discussion, { session });
				if (cause === "发言人变为只读") {
					await (await server.client(guest, context)).root(async (c) => {
						await (await c.get(Discussion, { session })).send(post("@Hooty 帮我看一眼"), c);
					}, context);
				} else if (cause === "被点名成员失去读权") {
					await group.send(post("@Hooty @小周 帮我看一眼"), ctx);
				} else {
					await group.send(post(direct ? "@Hooty 帮我看一眼" : "@Hooty 给读书会想三个开场，挑一个再列步骤"), ctx);
				}
				await worker.entered;
				const { rows } = await until(
					group.thread,
					(q) => q.rows.some((r) => r.kind === "post"),
					within("原发言", ctx),
				);
				const id = rows.find((r) => r.kind === "post")!.id;
				// 让进程内的真实工作进程接手原任务，能在模型调用中精确停住并检查取消信号。
				await h.host.root(
					async (c) => {
						if (direct)
							await (await c.get(Generate, { session })).start(
								{ jobs: [rows.find((r) => r.kind === "reply")!.id] },
								c,
							);
						else await (await c.get(StartDispatch, { session })).start({ id, attempt: 1 }, c);
					},
					context,
					{ principal: { kind: "server" } },
				);
				const signal = await started.promise;
				assert.equal(level, "medium", "群内普通回复和派工都使用当前会话档位");
				assert.equal(signal.aborted, false);
				const task = await ctx.get(WorkItem, { session, id });
				if (cause === "执行者被移除") {
					const view = await until(
						task.view,
						(v) => v?.progress.steps[0]?.state === "running",
						within("执行中", ctx),
					);
					await group.removeBot({ bot: view!.progress.steps[0]!.bot.bot }, ctx);
				} else if (cause === "被点名成员失去读权") {
					await share.unsetRole({ party: { kind: "person", person: guest.person } }, ctx);
				} else if (cause === "发言人变为只读") {
					await share.setRole({ party: { kind: "person", person: guest.person }, role: "viewer" }, ctx);
				} else await group.recall({ source: id }, ctx);
				await until(task.view, (v) => v === null, within("隐藏失效进度", ctx));
				await (await h.harness(context)).durable.waitForIdle(within("取消工作", ctx));
				assert.equal(signal.aborted, true);
				assert.equal(calls, 1);
				const latest = await until(group.thread, () => true, ctx);
				if (revoked) {
					const [reply, original] = latest.rows;
					assert.equal(original?.kind, "post");
					assert.ok(reply?.kind === "reply");
					assert.equal(reply.state, "failed");
					assert.equal(reply.text, "");
				} else {
					assert.deepEqual(
						latest.rows.map((r) => r.kind),
						cause === "执行者被移除" ? ["post"] : [],
					);
				}
			}, context);
			assert.deepEqual(h.errors, []);
		} finally {
			release.resolve();
			worker.release();
			await h.close(context);
		}
	});
}

it("已有个人 Bot 原样升级，新增记忆可重启读取", async (t) => {
	const old = hooty.local("bot-store", { version: 1, params: {}, members: { seed: method() } });
	const { bot, profile } = starters[0]!;
	const facet = defineFacet((host) =>
		host.serve(old, (_params, self) => {
			const records = self.table(ProfilesV1);
			return {
				seed: (ctx) =>
					self.tx((tx) => {
						tx.put(records, { person, bot, revision: 3, folded: profile.name, profile });
						return null;
					}, ctx),
			};
		}),
	);
	let server = await testServer({ facets: [{ name: "hooty.ui", facet }] }, context);
	t.after(() => server.close(context));
	const person = (await owner(server, context)).person;
	await server.host.root(async (ctx) => (await ctx.get(old, {})).seed(ctx), context);
	await server.stop(context);
	server = await testServer({ dataDir: server.dataDir, plugins: [plugin] }, context);
	await server.host.root(async (ctx) => {
		const store = await ctx.get(BotStore, {});
		const saved = await store.profile({ person, bot }, ctx);
		assert.deepEqual(saved, { bot, revision: 3, profile });
		await store.save({ person, edit: { ...saved, profile: { ...profile, memory: "保留偏好" } } }, ctx);
	}, context);
	await server.stop(context);
	server = await testServer({ dataDir: server.dataDir, plugins: [plugin] }, context);
	await server.host.root(async (ctx) => {
		const item = await (await ctx.get(BotStore, {})).profile({ person, bot }, ctx);
		assert.equal(item.profile.memory, "保留偏好");
		assert.equal(item.revision, 4);
	}, context);
});

it("CLI 群聊按发言停止单个回复，下一条不受影响", async (t) => {
	const { server, client, room } = await team(t, "继续回答");
	const me = await owner(server, context);
	const { token } = await (await server.host.get(SignIns, {}, context)).issue(
		{ person: me.person, name: me.name, kind: "device", provider: "test", subject: me.person, label: "CLI" },
		context,
	);
	const cli = (await server.host.registry(ServerCommands, context)).value.get("hooty-bot")!;
	const call = async (request: Record<string, string>) =>
		(await cli.run(context, { token, request })) as { taskId: string; state: string };
	await client.root(async (ctx) => {
		const group = await (await ctx.get(Bots, {})).createRoom(room, ctx);
		const chat = await ctx.get(Discussion, group);
		const worker = await holdWorker(t, server);
		try {
			const first = await call({ op: "bot run", room: group.session, text: "回答这一条", requestId: "first" });
			await worker.entered;
			const stop = { op: "task stop", task: first.taskId, requestId: "stop" };
			const stopped = await call(stop);
			assert.equal(stopped.state, "stopped", JSON.stringify(stopped));
			assert.deepEqual(await call(stop), stopped);
		} finally {
			worker.release();
		}
		const second = await call({ op: "bot run", room: group.session, text: "回答第二条", requestId: "second" });
		const thread = await until(
			chat.thread,
			(q) => q.rows.some((s) => s.kind === "reply" && s.state === "done"),
			within("继续答复", ctx),
		);
		assert.equal(thread.rows.filter((r) => r.kind === "reply" && r.state === "stopped").length, 1);
		assert.equal((await call({ op: "task status", task: second.taskId })).state, "succeeded");
	}, context);
});
