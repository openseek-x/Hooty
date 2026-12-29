// 同时走真实 worker、两个独立用户和持久化服务。脚本只回答，不参与本地发现。
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
	AllPeople,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import {
	addToDraft,
	afterSave,
	Discover,
	Discoveries,
	type Edit,
	emptyPaper,
	FollowUp,
	Notebook,
	outstanding,
	PAPER_LIMIT,
	resolvedSubject,
	sameSubject,
	suggest,
} from "../bot-work.ts";
import { WorkStore } from "../bot-work-store.ts";
import { Bots, MAIN, SessionBot, starters } from "../bots.ts";

const plugin = join(import.meta.dirname, "..");
const planner = starters[1]!.bot;
const locale = "zh-Hans" as const;
const answer = () => fauxAssistantMessage([fauxText("知道了")]);

async function setup(t: TestContext) {
	const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	const h = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, context);
	t.after(async () => {
		await h.close(context);
		await server.close(context);
	});
	const me = await owner(server, context);
	const client = await server.client(me, context);
	return { server, h, me, client };
}

it("只有明确的未完事项才进入主 Bot 的候选", () => {
	assert.deepEqual(outstanding("@小周，明天交稿"), ["@小周 明天交稿"]);
	assert.deepEqual(outstanding("@小周 不用改排版，明天只交初稿"), ["@小周 明天只交初稿"]);
	assert.deepEqual(outstanding("@小周 不用改小陈的排版，明天只交初稿"), ["@小周 明天只交初稿"]);
	assert.deepEqual(outstanding("想两个不需要道具的开场，挑一个不用准备的"), [
		"想两个不需要道具的开场",
		"挑一个不用准备的",
	]);
	assert.deepEqual(outstanding("想两个不需要道具的开场，不用了"), []);
	assert.deepEqual(outstanding("@小周 明天交初稿，不用了"), []);
	assert.deepEqual(outstanding("@小周 明天交初稿。另一个活动不用办了"), ["@小周 明天交初稿"]);
	assert.equal(suggest("明天发提纲")?.bot, MAIN);
	assert.equal(suggest("日期还没定")?.ready, false);
	assert.equal(suggest("明天要汇报，材料还没整理")?.bot, MAIN);
	assert.equal(resolvedSubject("初稿已经交了"), "初稿");
	assert.equal(resolvedSubject("今天已经交了"), undefined);
	assert.equal(resolvedSubject("我已经交了"), undefined);
	assert.equal(sameSubject("明天交初稿的修改记录", "初稿"), false);
	for (const line of [
		"你给灵感搭子拍个活吧",
		"你给灵感搭子派个活吧",
		"今天挺开心",
		"这个想法不错",
		"谢谢",
		"今天的灵感搭子很棒",
		"明天见",
		"明天会下雨吗？",
		"是否已经发了？",
		"日期已经定了",
		"明天交的初稿已经写好了",
		"明天交初稿，已经完成了",
		"明天交初稿吗？",
		"帮我整理明天的汇报",
		"今天交稿了",
		"I like this idea",
		"See you tomorrow",
	])
		assert.equal(suggest(line), undefined, line);
});

it("普通对话和已经交付的回答不追加卡片，同一事项在本人确认交付后收起", async (t) => {
	const { client, h } = await setup(t);
	await client.root(async (ctx) => {
		const inbox = await ctx.get(Discoveries, {});
		const delivered = () => fauxAssistantMessage([fauxText("汇报提纲已经整理好，先看结果，再看风险。")]);
		h.respond([delivered(), answer(), delivered(), answer(), answer(), delivered()]);
		await h.ask("你给灵感搭子拍个活吧", context);
		await h.ask("今天挺开心", context);
		await h.ask("明天要汇报，材料还没整理", context);
		await h.ask("明天交初稿", context);
		const first = await until(inbox.pending, (l) => !!l.rows.length, within("first", ctx));
		assert.deepEqual(
			first.rows.map((r) => r.bot),
			[MAIN],
		);
		await h.ask("明天交初稿。", context);
		await h.ask("初稿已经交了", context);
		await until(inbox.pending, (l) => !l.rows.length, within("delivered", ctx));
		assert.deepEqual(h.errors, []);
	}, context);
});

it("专属 Bot 仅署名，只有主 Bot 跟进和接收文稿，并发采纳与重放不重复", async (t) => {
	const { h, client, me } = await setup(t);
	await client.root(async (ctx) => {
		const source = { session: h.session };
		const directory = await ctx.get(Bots, {});
		const inbox = await ctx.get(Discoveries, {});
		await (await ctx.get(SessionBot, source)).choose({ bot: planner }, ctx);
		h.respond([answer()]);
		await h.ask("明天整理素材", context);
		await (await ctx.get(SessionBot, source)).choose({ bot: MAIN }, ctx);
		h.respond([answer()]);
		const sent = await h.ask("明天把提纲发出来", context);
		const item = (await until(inbox.pending, (l) => l.rows.length > 0, within("pending", ctx))).rows[0]!;
		assert.equal(item.bot, MAIN);
		assert.deepEqual((await until(inbox.pending, () => true, ctx)).rows, [item]);
		const card = await ctx.get(Discover, { ticket: item.ticket });
		const current = await until(card.card, Boolean, within("card", ctx));
		assert.equal(current?.session, h.session);
		assert.deepEqual(current?.suggestion.items, ["明天把提纲发出来"]);
		const profile = starters[1]!.profile;
		await directory.save({ bot: planner, revision: 0, profile: { ...profile, name: "安排" } }, ctx);
		const other = await directory.save({ revision: 0, profile }, ctx);
		const sourceBook = await ctx.get(Notebook, source);
		const signatures = await until(sourceBook.bylines, (rows) => rows.rows.length > 0, within("signed", ctx));
		assert.equal(signatures.rows[0]!.name, "理一理");
		assert.equal(signatures.rows[0]!.bot, planner);
		const open = (bot: typeof planner) => directory.start({ bot, kind: "home", model: null }, ctx);
		const wrong = await open(other.bot);
		const target = await open(MAIN);
		const notes = await ctx.get(Notebook, target);
		await notes.save({ revision: 0, text: "保留原文" }, ctx);
		const act = { home: target.session, action: "adopt" as const, locale };
		await assert.rejects(card.review({ ...act, home: wrong.session }, ctx), { code: "invalid" });
		await Promise.all([card.review(act, ctx), card.review(act, ctx)]);
		await assert.rejects(card.review({ ...act, action: "dismiss" }, ctx), { code: "invalid" });
		const paper = await until(notes.paper, (p) => p?.revision === 2, within("adopted", ctx));
		assert.equal(paper?.text, "保留原文\n\n行动清单\n1. 明天把提纲发出来");
		assert.deepEqual(await until((await ctx.get(Notebook, source)).paper, () => true, ctx), emptyPaper);
		assert.deepEqual(await until((await ctx.get(Notebook, wrong)).paper, () => true, ctx), emptyPaper);
		await until(inbox.pending, (l) => !l.rows.length, within("handled", ctx));
		await assert.rejects(ctx.get(FollowUp, source), { code: "forbidden" });
		await h.host.root(async (c) => {
			const feed = await c.get(FollowUp, source);
			await feed.offer(
				{ author: me.person, entry: sent.entry!, selected: MAIN, name: null, text: "明天把提纲发出来" },
				c,
			);
		}, context);
		assert.deepEqual((await until(inbox.pending, () => true, ctx)).rows, []);
		assert.deepEqual(h.errors, []);
	}, context);
});

it("待确认需先列出，文稿超限不吃掉建议，忽略与采纳互斥", async (t) => {
	const { client, h } = await setup(t);
	h.respond([answer(), answer(), answer()]);
	await h.ask("明天交稿，不用了", context);
	await h.ask("你好", context);
	await h.ask("日期还没定", context);
	await client.root(async (ctx) => {
		const inbox = await ctx.get(Discoveries, {});
		const all = (await until(inbox.pending, (l) => l.rows.length > 0, within("ask", ctx))).rows;
		assert.equal(all.length, 1);
		const card = await ctx.get(Discover, { ticket: all[0]!.ticket });
		const { session: home } = await (await ctx.get(Bots, {})).start({ kind: "home", bot: MAIN, model: null }, ctx);
		const paper = await ctx.get(Notebook, { session: home });
		const adopt = () => card.review({ home, action: "adopt", locale }, ctx);
		await assert.rejects(adopt(), { code: "invalid" });
		await card.review({ home, action: "list", locale }, ctx);
		await until(card.card, (c) => c?.suggestion.ready === true, within("ready", ctx));
		const full = await paper.save({ revision: 0, text: "a".repeat(PAPER_LIMIT) }, ctx);
		await assert.rejects(adopt(), { code: "invalid" });
		assert.deepEqual(await until(paper.paper, () => true, ctx), full);
		await card.review({ home, action: "dismiss", locale }, ctx);
		await assert.rejects(adopt(), { code: "invalid" });
		assert.deepEqual(await until(paper.paper, () => true, ctx), full);
		assert.deepEqual(h.errors, []);
	}, context);
});

it("共享来源和共享主聊天都阻断采纳，旧引用不保留预览，收回后可恢复", async (t) => {
	const { server, client, h } = await setup(t);
	const other = await person(server, { name: "Other", in: [] }, context);
	const party = { kind: "person", person: other.person } as const;
	const guest = await server.client(other, context);
	await client.root(async (ctx) => {
		const source = { session: h.session };
		const target = await (await ctx.get(Bots, {})).start({ bot: MAIN, kind: "home", model: null }, ctx);
		const paper = await ctx.get(Notebook, source);
		const inbox = await ctx.get(Discoveries, {});
		await paper.save({ text: "private", revision: 0 }, ctx);
		await (await ctx.get(SessionBot, source)).choose({ bot: planner }, ctx);
		h.respond([answer(), answer(), answer()]);
		await h.ask("你好", context);
		await (await ctx.get(SessionBot, source)).choose({ bot: MAIN }, ctx);
		await h.ask("明天整理方案", context);
		const item = (await until(inbox.pending, (l) => l.rows.length > 0, within("first", ctx))).rows[0]!;
		const card = await ctx.get(Discover, { ticket: item.ticket });
		await until(card.card, Boolean, within("readable", ctx));
		await until(paper.bylines, (l) => l.rows.length === 1, within("signed", ctx));
		const share = withTicks(await ctx.get(Workspace, { workspace: h.session }), "share")!;
		const home = withTicks(await ctx.get(Workspace, { workspace: target.session }), "share")!;
		const adopt = () => card.review({ action: "adopt", home: target.session, locale }, ctx);
		await home.setRole({ party, role: "participant" }, ctx);
		await assert.rejects(adopt(), { code: "invalid" });
		await home.unsetRole({ party }, ctx);
		await share.setRole({ party, role: "participant" }, ctx);
		await until(card.card, (c) => c === null, within("hidden", ctx));
		assert.equal(await until(paper.paper, () => true, ctx), null);
		assert.deepEqual((await until(paper.bylines, () => true, ctx)).rows, []);
		await assert.rejects(paper.save({ text: "overwrite", revision: 1 }, ctx), { code: "invalid" });
		await assert.rejects(adopt(), { code: "invalid" });
		await h.ask("明天去别处", context);
		await guest.root(async (c) => {
			assert.equal(await until((await c.get(Notebook, source)).paper, () => true, c), null);
			await assert.rejects(c.get(Discover, { ticket: item.ticket }), { code: "forbidden" });
			assert.deepEqual((await until((await c.get(Discoveries, {})).pending, () => true, c)).rows, []);
		}, context);
		await share.unsetRole({ party }, ctx);
		await until(card.card, Boolean, within("restored", ctx));
		assert.equal((await until(paper.paper, Boolean, ctx))?.text, "private");
		await adopt();
		await until(inbox.pending, (l) => !l.rows.length, within("no shared items", ctx));
	}, context);
});

it("同一个版本只允许一份不同的修改，归档保留，重启恢复，其他会话和群聊隔离", async (t) => {
	let server = await testServer({ plugins: [plugin] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const { home, other, saved } = await (await server.client(me, context)).root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const home = await bots.start({ kind: "home", bot: MAIN, model: null }, ctx);
		const other = await bots.start({ kind: "topic", bot: MAIN, model: null }, ctx);
		const room = await bots.createRoom({ name: "Team", bots: [MAIN], model: null }, ctx);
		const note = await ctx.get(Notebook, home);
		const results = await Promise.allSettled(["A", "B"].map((text) => note.save({ text, revision: 0 }, ctx)));
		assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
		const saved = await until(note.paper, (p) => p?.revision === 1, within("saved", ctx));
		assert.deepEqual(await note.save({ text: saved!.text, revision: 0 }, ctx), saved);
		const group = await ctx.get(Notebook, room);
		assert.equal(await until(group.paper, () => true, ctx), null);
		await assert.rejects(group.save({ text: "group", revision: 0 }, ctx), { code: "invalid" });
		const move = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "move")!;
		await move.archiveWorkspace({ workspace: home.session, archived: true }, ctx);
		await until(note.state, (s) => s.kind !== "live", within("archived", ctx));
		await move.archiveWorkspace({ workspace: home.session, archived: false }, ctx);
		return { home, other, saved };
	}, context);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		assert.deepEqual(await until((await ctx.get(Notebook, home)).paper, Boolean, ctx), saved);
		assert.deepEqual(await until((await ctx.get(Notebook, other)).paper, Boolean, ctx), emptyPaper);
	}, context);
});

it("保存时再添加回复，旧正文与新回复各留一份，重复点击不重复追加", () => {
	const first = { key: "a", markdown: "第一条" };
	const staged = addToDraft(undefined, first);
	assert.equal(addToDraft(staged, first), staged);
	const submitted: Edit = { ...staged, kind: "edit", text: "原文\n\n第一条", revision: 2 };
	const saved = { text: submitted.text, revision: 3 };
	const next = addToDraft(submitted, { key: "b", markdown: "第二条" });
	assert.equal(afterSave(submitted, submitted, saved), undefined);
	assert.deepEqual(afterSave(next, submitted, saved), {
		kind: "edit",
		last: "b",
		text: "原文\n\n第一条\n\n第二条",
		revision: 3,
	});
});

it("个人待办和文稿按索引或主键定位，列表不另建排序表", async (t) => {
	const plans: string[] = [];
	const prepare = DatabaseSync.prototype.prepare;
	t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
		if (sql.startsWith("SELECT") && sql.includes("hooty.ui.bot-work-store:")) {
			const table = sql.includes("hooty.ui.bot-bylines")
				? "bylines"
				: sql.includes("hooty.ui.bot-papers")
					? "papers"
					: "offers";
			plans.push(
				...prepare
					.call(this, `EXPLAIN QUERY PLAN ${sql}`)
					.all()
					.map((step) => `${table} ${step.detail}`),
			);
		}
		return prepare.call(this, sql);
	});
	const { client, h } = await setup(t);
	await client.root(async (ctx) => {
		const inbox = await ctx.get(Discoveries, {});
		h.respond([answer()]);
		await h.ask("明天交初稿", context);
		const item = (await until(inbox.pending, (l) => l.rows.length > 0, within("new", ctx))).rows[0]!;
		const card = await ctx.get(Discover, { ticket: item.ticket });
		await until(card.card, Boolean, within("index", ctx));
		const note = await ctx.get(Notebook, { session: h.session });
		await until(note.paper, Boolean, ctx);
		await until(note.bylines, () => true, ctx);
	}, context);
	const steps = plans.join("\n");
	for (const detail of [
		"bylines SEARCH t USING PRIMARY KEY (session=?)",
		"by_owner (person=? AND pending=?)",
		"by_ticket (person=? AND ticket=?)",
		"USING PRIMARY KEY (session=? AND entry=?)",
		"papers SEARCH t USING PRIMARY KEY (person=? AND session=?)",
	])
		assert.ok(steps.includes(detail), steps);
	assert.ok(!steps.includes("TEMP B-TREE"), steps);
});

it("来源归档时旧预览不可用，恢复后同一张卡可见", async (t) => {
	const { h, client } = await setup(t);
	const { item, initial } = await client.root(async (ctx) => {
		const inbox = await ctx.get(Discoveries, {});
		h.respond([answer()]);
		await h.ask("明天把提纲发出来", context);
		const item = (await until(inbox.pending, (l) => l.rows.length > 0, within("inbox", ctx))).rows[0]!;
		const detail = await ctx.get(Discover, { ticket: item.ticket });
		const initial = await until(detail.card, Boolean, within("visible", ctx));
		const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "move")!;
		const watch = await detail.card.watch(ctx);
		try {
			await root.archiveWorkspace({ workspace: h.session, archived: true }, ctx);
			await until(detail.card, (c) => c === null, within("hidden", ctx));
			const target = await (await ctx.get(Bots, {})).start({ kind: "home", bot: MAIN, model: null }, ctx);
			await assert.rejects(detail.review({ home: target.session, action: "adopt", locale }, ctx), {
				code: "invalid",
			});
		} finally {
			await watch.stop();
		}
		return { item, initial };
	}, context);
	await client.root(async (ctx) => {
		// 关闭后重新进入，已归档的 ShareList 直接拒绝准入。
		await assert.rejects(ctx.get(Discover, { ticket: item.ticket }), { code: "forbidden" });
		const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "move")!;
		await root.archiveWorkspace({ workspace: h.session, archived: false }, ctx);
		const restored = await ctx.get(Discover, { ticket: item.ticket });
		assert.deepEqual(await until(restored.card, Boolean, within("restored", ctx)), initial);
	}, context);
});

it("永久删除会话、移除人员分别清理个人文稿与建议，不影响其他会话和账号", async (t) => {
	const { me, client, server, h } = await setup(t);
	const other = await person(server, { name: "Guest", in: [] }, context);
	const things = await thingsStore(server.host, context);
	await client.root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const open = () => bots.start({ kind: "topic", bot: planner, model: null }, ctx);
		const first = { person: me.person, ...(await open()) };
		const second = { person: me.person, ...(await open()) };
		const guest = { person: other.person, session: h.session };
		await server.host.root(async (c) => {
			const store = await c.get(WorkStore, {});
			const count = async (key: typeof first) => {
				const papers = await store.papers.one.page(key, 1, c);
				const names = await store.bylines.mine.page(key, 1, c);
				const offers = await store.offers.one.page({ session: key.session, entry: 1 }, 1, c);
				return papers.items.length + names.items.length + offers.items.length;
			};
			const empty = async (key: typeof first) => {
				const wait = within("removed", c);
				while (await count(key)) await setImmediate(undefined, { signal: wait.abortSignal });
			};
			for (const key of [first, second, guest]) {
				const workspace = await c.get(SessionAccess, {
					session: key.session,
					callerKey: callerKeyOf({ kind: "person", person: me.person }),
				});
				const thing = workspace.answer.value!.agentThing;
				await store.savePaper({ ...key, paper: { revision: 0, text: "私稿" } }, c);
				await store.offer(
					{
						...key,
						thing,
						entry: 1,
						byline: { entry: 1, bot: planner, name: "理一理" },
						suggestion: { bot: MAIN, approach: "organize", items: ["明天交稿"], ready: true },
					},
					c,
				);
				assert.equal(await count(key), 3);
			}
			await things.removeWorkspace({ workspace: first.session }, c);
			await empty(first);
			assert.equal(await count(second), 3);
			await (await ctx.get(AllPeople, {})).removePerson({ person: other.person }, ctx);
			await empty(guest);
			assert.equal(await count(second), 3);
		}, context);
	}, context);
});

it("建议写入故障不阻断下一轮，重启后没有空卡", async (t) => {
	let server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const h = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, context);
	try {
		// 只让这个临时 Pi 的第一条建议写入失败。实际数据库提交被拒会停用相应的 Chord 存储。
		const prepare = DatabaseSync.prototype.prepare;
		const failure = Promise.withResolvers<void>();
		const fault = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
			if (sql.startsWith("INSERT") && sql.includes("hooty.ui.bot-work-store:hooty.ui.bot-offers")) {
				failure.resolve();
				throw new Error("test: offer write failed");
			}
			return prepare.call(this, sql);
		});
		h.respond([answer(), answer()]);
		assert.equal((await h.ask("明天交稿", context)).status, "done");
		await failure.promise;
		fault.mock.restore();
		assert.equal((await h.ask("谢谢", context)).status, "done");
	} finally {
		await h.close(context);
	}
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const inbox = await ctx.get(Discoveries, {});
		assert.deepEqual((await until(inbox.pending, () => true, ctx)).rows, []);
	}, context);
});
