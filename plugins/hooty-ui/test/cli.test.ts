// 走真实设备身份、命令入口和临时库。服务进程和工作进程都只使用测试模型。
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type JsonValue,
	method,
	type PersonId,
	type SessionId,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerCommands } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, REVISION_ENTRY, ROOT_MAIN, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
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
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { Bots, MAIN, starters } from "../bots.ts";
import { CliStore, ReceiptsV1 } from "../cli-store.ts";
import { WorkItem } from "../dispatch.ts";
import { hooty } from "../plugin.ts";
import { Discussion } from "../room.ts";

const plugin = join(import.meta.dirname, "..");
async function setup(t: TestContext) {
	let server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const me = await owner(server, context);
	const guest = await person(server, { name: "小周", in: [] }, context);
	const auth = await server.host.get(SignIns, {}, context);
	const as = async ({ person, name }: { person: PersonId; name: string }) => {
		const { token } = await auth.issue(
			{ person, name, provider: "test", subject: person, label: "CLI", kind: "device" },
			context,
		);
		return async (op: string, params: Record<string, JsonValue> = {}) => {
			const command = (await server.host.registry(ServerCommands, context)).value.get("hooty-bot")!;
			const result = await command.run(context, { token, request: { op, ...params } });
			return result as {
				ok: boolean;
				error?: { code: string };
				requestId: string;
				botId: string;
				taskId: string;
				sessionId: SessionId;
				messageId: string;
				state: string;
				result: string;
				bots: { botId: string; name: string }[];
				rooms: { roomId: string }[];
				members: { memberId: string }[];
				tasks: { taskId: string; state: string }[];
				steps: { state: string; result: string }[];
			};
		};
	};
	const own = await as(me),
		other = await as(guest);
	const client = await server.client(me, context);
	const pi = await server.host.root(async (c) => (await thingsStore(server.host, c)).pi, context);
	const provider = await testModelProvider(server, { workspace: pi, by: me, script: ["脚本答复"] }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const restart = async () => {
		server = await server.restart(context);
		return server;
	};
	return { client, server, as, me, guest, own, other, model, restart };
}
it("CLI 设备登录隔离、并发重放、同名拒绝和登出", async (t) => {
	const { own, other } = await setup(t);
	const input = {
		requestId: "user1",
		text: JSON.stringify({ name: "小云", instructions: "私人资料", memory: "私有记忆" }),
	};
	const [a, b] = await Promise.all([own("bot create", input), own("bot create", input)]);
	assert.equal(a.ok, true, JSON.stringify(a));
	assert.ok(a.botId);
	assert.deepEqual(a, b);
	assert.equal((await own("bot create", { ...input, requestId: "different" })).error?.code, "duplicate_bot");
	const personal = await own("bot list");
	assert.ok(personal.bots.some((bot) => bot.botId === a.botId));
	assert.doesNotMatch(JSON.stringify(personal), /私人资料|私有记忆/);
	assert.ok(!(await other("bot list")).bots.some((bot) => bot.botId === a.botId));
	assert.equal((await other("bot create", input)).error?.code, "forbidden");
	assert.equal((await other("bot list", { person: "root" })).error?.code, "invalid_argument");
	assert.equal(
		(await own("bot create", { requestId: "leak", text: '{"name":"X","room":"A"}' })).error?.code,
		"invalid_argument",
	);
	assert.equal((await own("bot logout")).ok, true);
	assert.equal((await own("bot list")).error?.code, "unauthenticated");
});
it("CLI 同名群、同名成员按 ID 发言，拒绝跨群与只读重放", async (t) => {
	const { own, other, client, me, guest, server, model } = await setup(t);
	const second = await person(server, { name: guest.name, in: [] }, context);
	await client.root(async (ctx) => {
		const lib = await ctx.get(Bots, {});
		const group = { name: "一起写", model, people: [guest.person, second.person] };
		const a = await lib.createRoom({ ...group, bots: [MAIN] }, ctx);
		const b = await lib.createRoom({ ...group, bots: [starters[0]!.bot] }, ctx);
		const aa = await ctx.get(Discussion, a),
			bb = await ctx.get(Discussion, b);
		const rooms = await other("room list");
		assert.equal(rooms.rooms.length, 2);
		const room = a.session;
		assert.equal((await other("room list", { room })).members.length, 3);
		const post = { room, text: "@Hooty @小周 看一下", mention: [second.person, me.person], requestId: "post" };
		const results = await Promise.all([other("room send", post), other("room send", post)]);
		assert.ok(results[0].messageId, JSON.stringify(results[0]));
		assert.deepEqual(results[0], results[1]);
		const thread = await until(aa.thread, (q) => q.rows.length > 0, within("收到发言", ctx));
		assert.equal(thread.rows.length, 1);
		const line = thread.rows[0]!;
		assert.equal(line.author.person, guest.person);
		assert.equal(line.id, results[0].messageId);
		assert.deepEqual(line.mentions, post.mention);
		assert.equal((await other("room send", { ...post, room: b.session })).error?.code, "request_conflict");
		assert.equal((await other("room send", { ...post, text: "不同" })).error?.code, "request_conflict");
		assert.equal(
			(await other("room send", { ...post, requestId: "invalid", mention: ["other"] })).error?.code,
			"invalid_member",
		);
		const run = { room: b.session, text: "你好", requestId: "not-invited" };
		assert.equal((await other("bot run", run)).error?.code, "invalid_bot");
		const bot = (await other("bot list", { room: b.session })).bots[0]!.botId;
		assert.equal((await other("bot run", { ...run, bot, room, requestId: "wrong" })).error?.code, "invalid_bot");
		assert.deepEqual((await until(bb.thread, () => true, ctx)).rows, []);
		const party = { kind: "person", person: guest.person } as const;
		const share = withTicks(await ctx.get(Workspace, { workspace: room }), "share")!;
		await share.setRole({ party, role: "viewer" }, ctx);
		assert.equal((await other("room send", post)).error?.code, "forbidden");
		const work = { room, text: "只回答一次", requestId: "group-run" };
		const receipt = await own("bot run", work);
		assert.ok(receipt.taskId, JSON.stringify(receipt));
		assert.deepEqual(await own("bot run", work), receipt);
		const task = receipt.taskId;
		const done = await until(
			aa.thread,
			(q) => q.rows.some((r) => r.kind === "reply" && r.state === "done"),
			within("群答复", ctx),
		);
		assert.equal(done.rows.length, 3);
		assert.equal((await other("task status", { task })).result, "脚本答复");
		assert.equal((await other("task stop", { task, requestId: "no" })).error?.code, "forbidden");
		assert.deepEqual(
			(await other("task list", { room })).tasks.map((x) => x.taskId),
			[task],
		);
		await share.unsetRole({ party }, ctx);
		assert.equal((await other("task status", { task })).error?.code, "forbidden");
		assert.equal((await other("room send", post)).error?.code, "forbidden");
		assert.deepEqual((await other("task list")).tasks, []);
	}, context);
});

it("CLI 新会话重放、共享续聊和任务状态只读查询", async (t) => {
	const { server, client, own, other, guest, model } = await setup(t);
	const bot = await own("bot create", {
		text: JSON.stringify({ name: "私人", model, instructions: "只用于个人" }),
		requestId: "created",
	});
	assert.ok(bot.botId, JSON.stringify(bot));
	const run = { new: true, bot: bot.botId, text: "测试一轮", requestId: "first" };
	const [result, replay] = await Promise.all([own("bot run", run), own("bot run", run)]);
	assert.ok(result.taskId, JSON.stringify(result));
	assert.deepEqual(result, replay);
	const session = result.sessionId,
		task = result.taskId;
	await client.root(async (ctx) => {
		const chat = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read")!;
		const wait = async (n: number) =>
			until(
				chat.view,
				(v) => ((v as ConversationView | null)?.entries.filter((e) => e.kind === "pi.assistant").length ?? 0) >= n,
				within("会话答复", ctx),
			);
		await wait(1);
		for (let i = 0; i < 10; i++) {
			const status = await own("task status", { task });
			assert.equal(status.result, "脚本答复", JSON.stringify(status));
		}
		assert.deepEqual(
			(await own("task list", { session })).tasks.map((x) => x.taskId),
			[task],
		);
		assert.equal((await other("task status", { task })).error?.code, "forbidden");
		const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		await share.setRole({ party, role: "viewer" }, ctx);
		assert.equal((await other("bot run", { session, text: "不发", requestId: "viewer" })).error?.code, "forbidden");
		await share.setRole({ party, role: "participant" }, ctx);
		assert.equal(
			(await other("bot run", { session, text: "私有", bot: bot.botId, requestId: "private" })).error?.code,
			"invalid_bot",
		);
		const next = await other("bot run", { session, text: "补充", requestId: "more" });
		assert.ok(next.taskId, JSON.stringify(next));
		await wait(2);
		await server.host.root(async (c) => {
			const control = await c.get(SessionControl, { session });
			const answers = await control.answer({ entries: 20 }, c);
			assert.equal(answers.answers.length, 2);
			assert.equal(answers.answers[1]?.author?.kind, "person");
		}, context);
		await share.unsetRole({ party }, ctx);
		assert.equal((await other("task status", { task: next.taskId })).error?.code, "forbidden");
	}, context);
});

const subagents = join(import.meta.dirname, "../../../apps/roam/plugins/subagents");
const answer = (text: string) => fauxAssistantMessage([fauxText(text)]);
const prompt = "同时做两件事，给我三个开场点子，另外列一份物品清单。";
it("CLI 派工和聊天共用步骤，部分完成只列一次，普通聊天派工也可见", async (t) => {
	const { server, own } = await setup(t);
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	try {
		h.respond([answer("一份结果"), answer(""), answer("部分完成")]);
		await h.ask(prompt, context);
		const list1 = await own("task list", { session: h.session });
		assert.equal(list1.tasks.length, 1);
		const progress = await own("task status", { task: list1.tasks[0]!.taskId });
		assert.equal(progress.state, "partial", JSON.stringify(progress));
		assert.deepEqual(progress.steps.map((s) => s.result).sort(), ["", "一份结果"]);
		assert.deepEqual(await own("task list"), list1);
		h.respond([answer("A"), answer("B"), answer("合并")]);
		await h.ask(prompt, context);
		const list = await own("task list", { session: h.session });
		assert.equal(list.tasks.length, 2, JSON.stringify(list));
		const task = list.tasks.find((item) => item.taskId !== list1.tasks[0]!.taskId)!.taskId;
		const status = await own("task status", { task });
		assert.equal(status.steps.length, 2);
		assert.deepEqual(await own("task stop", { task, requestId: "keep" }), { ...status, requestId: "keep" });
		assert.deepEqual(h.errors, []);
	} finally {
		await h.close(context);
	}
});
it("CLI 停止在途子任务，客户端取得同一终态，重放不影响下一次执行", async (t) => {
	const { server, own, client } = await setup(t);
	const h = await testHarness(server, { plugins: [plugin, subagents], settings: "agent thing" }, context);
	const started = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	const model = async (_: unknown, opts?: { signal?: AbortSignal }) => {
		const signal = opts!.signal!;
		signals.push(signal);
		if (signals.length === 2) started.resolve();
		await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		return answer("迟到");
	};
	try {
		h.respond([model, model, answer("已停止")]);
		const asking = h.ask(prompt, context);
		await started.promise;
		const opened = await h.harness(context);
		const [input] = (await (await opened.durable.root(context)).context(context)).entries.filter(
			(e) => e.model?.[0]?.role === "user",
		);
		const listing = await own("task list", { session: h.session });
		const request = { task: listing.tasks[0]!.taskId, requestId: "cancel" };
		await client.root(async (ctx) => {
			const current = await ctx.get(WorkItem, { session: h.session, id: `p${input!.id}` });
			const stopped = await own("task stop", request);
			assert.ok(["stopping", "stopped"].includes(stopped.state), JSON.stringify(stopped));
			await until(current.view, (v) => v?.progress.state === "stopped", within("已停止", ctx));
		}, context);
		await asking;
		assert.ok(signals.every((s) => s.aborted));
		const last = await own("task stop", request);
		assert.equal(last.state, "stopped");
		assert.doesNotMatch(JSON.stringify(last), /迟到/);
		h.respond([answer("下一项")]);
		assert.equal((await h.ask("不用分工", context)).status, "done");
	} finally {
		await h.close(context);
	}
});
it("CLI 请求按人和请求号、任务号、会话索引读取，不扫描回执正文", async (t) => {
	const { own, model, client } = await setup(t);
	const plans: string[] = [];
	const prepare = DatabaseSync.prototype.prepare;
	t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
		if (sql.startsWith("SELECT") && sql.includes("hooty.ui.cli-requests")) {
			plans.push(
				...prepare
					.call(this, `EXPLAIN QUERY PLAN ${sql}`)
					.all()
					.map((row) => String(row.detail)),
			);
		}
		return prepare.call(this, sql);
	});
	const bot = await own("bot create", { requestId: "create", text: JSON.stringify({ name: "林", model }) });
	const run = await own("bot run", { new: true, bot: bot.botId, requestId: "run", text: "你好" });
	await client.root(async (ctx) => {
		const chat = withTicks(
			await ctx.get(AgentConversation, { session: run.sessionId, conversation: ROOT_MAIN }),
			"read",
		)!;
		await until(
			chat.view,
			(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") ?? false,
			within("索引测试答复", ctx),
		);
	}, context);
	await own("task status", { task: run.taskId });
	await own("task list", { session: run.sessionId });
	await own("task list");
	for (const key of ["PRIMARY KEY", "by_ticket", "by_session", "by_op"])
		assert.ok(
			plans.some((p) => p.includes(key)),
			plans.join("\n"),
		);
	assert.ok(!plans.some((p) => p.includes("SCAN") || p.includes("TEMP B-TREE")), plans.join("\n"));
});

it("CLI 新建的多步派工在客户端和命令行显示同一份汇总", async (t) => {
	const { client, own, model } = await setup(t);
	await client.root(async (ctx) => {
		const { session } = await (await ctx.get(Bots, {})).start({ bot: MAIN, kind: "topic", model }, ctx);
		const chat = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read")!;
		const run = { session, text: "给读书会想三个开场，挑一个最省准备的，帮我列出步骤。", requestId: "parts" };
		const receipt = await own("bot run", run);
		assert.ok(receipt.taskId, JSON.stringify(receipt));
		const view = (await until(
			chat.view,
			(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") ?? false,
			within("最终答复", ctx),
		)) as ConversationView;
		const item = await ctx.get(WorkItem, {
			session,
			id: `p${view.entries.find((e) => e.model?.[0]?.role === "user")!.id}`,
		});
		const answer = await until(item.view, () => true, ctx);
		const status = await own("task status", { task: receipt.taskId });
		assert.equal(status.state, "succeeded", JSON.stringify(status));
		assert.equal(answer?.progress.steps.length, 2, JSON.stringify(status));
		assert.deepEqual(
			status.steps.map((s) => s.result),
			answer.progress.steps.map((s) => s.output),
		);
		assert.deepEqual(
			(await own("task list", { session })).tasks.map((x) => x.taskId),
			[receipt.taskId],
		);
		assert.deepEqual(await own("bot run", run), receipt);
	}, context);
});

for (const action of ["编辑", "回退"]) {
	it(`CLI ${action}后原任务对本人和新增查看者均不可见，重启不恢复`, async (t) => {
		const { client, own, other, guest, model, restart } = await setup(t);
		const { session, task, run } = await client.root(async (ctx) => {
			const { session } = await (await ctx.get(Bots, {})).start({ bot: MAIN, kind: "topic", model }, ctx);
			const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
			const chat = withTicks(feed, "read")!,
				edit = withTicks(feed, "configure")!;
			const run = { session, text: "原问题", requestId: "run" };
			const { taskId: task } = await own("bot run", run);
			const view = (await until(
				chat.view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") ?? false,
				within("初次答复", ctx),
			)) as ConversationView;
			const entry = view.entries.find((e) => e.model?.[0]?.role === "user")!.id;
			assert.equal((await own("task status", { task })).result, "脚本答复");
			await edit.revise(
				{
					entry,
					through: view.entries.at(-1)!.id,
					requestId: "rewind",
					...(action === "编辑" ? { parts: ["另一问题"] } : {}),
				},
				ctx,
			);
			await until(
				chat.view,
				(v) =>
					(v as ConversationView | null)?.entries.some(
						(e) =>
							e.id > view.entries.at(-1)!.id && e.kind === (action === "编辑" ? "pi.assistant" : REVISION_ENTRY),
					) ?? false,
				within("修订完成", ctx),
			);
			assert.equal((await own("task status", { task })).error?.code, "forbidden");
			const share = withTicks(await ctx.get(Workspace, { workspace: session }), "share")!;
			await share.setRole({ party: { kind: "person", person: guest.person }, role: "viewer" }, ctx);
			return { session, task, run };
		}, context);
		const verify = async () => {
			assert.deepEqual((await other("task list", { session })).tasks, []);
			assert.equal((await other("task status", { task })).error?.code, "forbidden");
			assert.equal((await own("task stop", { task, requestId: "cancel" })).error?.code, "forbidden");
			assert.equal((await own("bot run", run)).error?.code, "forbidden");
		};
		await verify();
		await restart();
		await verify();
	});
}

it("CLI 重启后列已完成任务不启动会话进程", async (t) => {
	const { client, own, model, restart } = await setup(t);
	const ids: string[] = [];
	for (let i = 0; i < 3; i++) {
		await client.root(async (ctx) => {
			const { session } = await (await ctx.get(Bots, {})).start({ bot: MAIN, kind: "topic", model }, ctx);
			const chat = withTicks(await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN }), "read")!;
			const job = await own("bot run", { session, text: "给一句话", requestId: `run${i}` });
			assert.ok(job.taskId, JSON.stringify(job));
			ids.push(job.taskId);
			await until(
				chat.view,
				(v) => (v as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant") ?? false,
				within("答复", ctx),
			);
		}, context);
	}
	const server = await restart();
	assert.deepEqual(await server.workers(context), {});
	const reply = await own("task list");
	assert.deepEqual(reply.tasks.map((t) => t.taskId).sort(), ids.sort());
	assert.ok(reply.tasks.every((t) => t.state === "succeeded"));
	assert.doesNotMatch(JSON.stringify(reply), /脚本答复/);
	assert.deepEqual(await server.workers(context), {});
});

it("CLI 旧回执升级保留编号，回退后的迟到报告不能复活任务", async (t) => {
	const session = ids.session(uuidv7()),
		person = ids.person("lin");
	const tickets = Array.from({ length: 65 }, () => uuidv7()).sort();
	const previous = hooty.local("cli-store", { version: 1, params: {}, members: { seed: method() } });
	const facet = defineFacet((host) =>
		host.serve(previous, (_params, self) => {
			const table = self.table(ReceiptsV1);
			return {
				seed: (ctx) =>
					self.tx((tx) => {
						for (const ticket of tickets)
							tx.put(table, {
								session,
								person,
								request: ticket,
								ticket,
								hash: "digest",
								bot: MAIN,
								op: "bot run",
								phase: "accepted",
							});
						return null;
					}, ctx),
			};
		}),
	);
	let server = await testServer({ facets: [{ name: "hooty.ui", facet }] }, context);
	t.after(() => server.close(context));
	await server.host.root(async (ctx) => (await ctx.get(previous, {})).seed(ctx), context);
	await server.stop(context);
	server = await testServer({ dataDir: server.dataDir, plugins: [plugin] }, context);
	await server.host.root(async (ctx) => {
		const store = await ctx.get(CliStore, {});
		const page = await store.pending({ session, after: "" }, ctx);
		assert.equal(page.length, 64);
		const last = await store.pending({ session, after: page.at(-1)! }, ctx);
		assert.deepEqual([...page, ...last], tickets);
		const ticket = tickets[0]!;
		const read = async () => (await store.receipts.one.page({ ticket }, 1, ctx)).items[0]!;
		assert.equal((await read()).status, "");
		const data = { session, items: [{ ticket, entry: 9, status: "succeeded" as const }] };
		await store.save(data, ctx);
		assert.equal((await read()).entry, 9);
		await store.withdraw({ session, range: { from: 8, through: 12 } }, ctx);
		await store.save(data, ctx);
		assert.equal((await read()).status, "withdrawn");
		assert.equal((await read()).hash, "digest");
		assert.deepEqual(await store.pending({ session, after: "" }, ctx), tickets.slice(1));
	}, context);
});

it("CLI 首次上报和受理无论谁先到都保留最新进度", async (t) => {
	const { client, model, me, server } = await setup(t);
	const { session } = await client.root(
		async (ctx) => (await ctx.get(Bots, {})).start({ bot: MAIN, kind: "topic", model }, ctx),
		context,
	);
	const person = me.person;
	await server.host.root(async (ctx) => {
		const store = await ctx.get(CliStore, {});
		for (const firstReport of [false, true]) {
			const request = uuidv7();
			const fresh = await store.begin({ person, request, session, bot: MAIN, hash: "digest", op: "bot run" }, ctx);
			if (firstReport)
				await store.save({ session, items: [{ ticket: fresh.ticket, entry: 15, status: "running" }] }, ctx);
			const accepted = await store.advance({ session, request, person, phase: "accepted" }, ctx);
			assert.equal(accepted.status, firstReport ? "running" : "queued");
		}
	}, context);
});
