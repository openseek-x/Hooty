// 真实服务和两个身份，检验个人资料、主聊天并发、共享降权与资源回收。
import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { owner, type PagePerson, person, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Bots, blank, MAIN, SessionBot, SessionBrief, starters } from "../bots.ts";

const plugin = join(import.meta.dirname, "..");
async function setup() {
	const server = await testServer({ plugins: [plugin] }, context);
	const me = await owner(server, context);
	const as = async <T>(who: PagePerson, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		(await server.client(who, context)).root(run, context);
	return { server, me, as };
}

it("个人资料按人隔离，重名和过期编辑在写事务中拒绝", async (t) => {
	const { server, me, as } = await setup();
	t.after(() => server.close(context));
	const guest = await person(server, { name: "Guest", in: [] }, context);
	await as(me, async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const profile = { ...blank, name: "  One ", instructions: "private", memory: "我的偏好" };
		const edit = { profile, revision: 0 };
		const saved = await bots.save(edit, ctx);
		assert.equal(saved.profile.name, "One");
		assert.equal(saved.profile.memory, "我的偏好");
		await assert.rejects(bots.save({ ...edit, profile: { ...profile, name: "one" } }, ctx), { code: "invalid" });
		await assert.rejects(bots.save({ ...edit, profile: { ...profile, name: " HOOTY " } }, ctx), { code: "invalid" });
		const renamed = await bots.save({ ...saved, profile: { ...profile, name: "Two" } }, ctx);
		assert.equal(saved.bot, renamed.bot);
		await assert.rejects(bots.save(saved, ctx), { code: "invalid" });
		assert.deepEqual(
			(await until(bots.profiles, (list) => list.rows[0]?.revision === 2, within("renamed", ctx))).rows,
			[renamed],
		);
		await as(guest, async (other) => {
			const own = await other.get(Bots, {});
			assert.deepEqual((await until(own.profiles, () => true, other)).rows, []);
			await assert.rejects(own.save(edit, other), { code: "forbidden" });
			await assert.rejects(own.save(renamed, other), { code: "forbidden" });
			await assert.rejects(own.start({ bot: MAIN, kind: "home", model: null }, other), { code: "forbidden" });
		});
	});
});

it("同时打开只建一个主聊天，新话题独立，共享后个人选择不可见，撤权后原引用失效", async (t) => {
	const { server, me, as } = await setup();
	t.after(() => server.close(context));
	const guest = await person(server, { name: "Guest", in: [] }, context);
	await as(me, async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const open = () => bots.start({ bot: MAIN, kind: "home", model: null }, ctx);
		const [a, b] = await Promise.all([open(), open()]);
		assert.deepEqual(a, b);
		const topic = await bots.start({ bot: MAIN, kind: "topic", model: null }, ctx);
		assert.notEqual(a.session, topic.session);
		const bot = await ctx.get(SessionBot, a);
		assert.equal(await until(bot.editable, () => true, ctx), true);
		await bot.choose({ bot: starters[0]!.bot }, ctx);
		assert.equal((await until(bot.chat, () => true, ctx)).selected, starters[0]!.bot);
		assert.equal((await until((await ctx.get(SessionBot, topic)).chat, () => true, ctx)).selected, MAIN);
		await assert.rejects(ctx.get(SessionBrief, a), { code: "forbidden" });
		const group = withTicks(await ctx.get(Workspace, { workspace: a.session }), "share")!;
		const party = { kind: "person", person: guest.person } as const;
		await group.setRole({ party, role: "viewer" }, ctx);
		await until(bot.shared, Boolean, within("shared", ctx));
		await assert.rejects(open(), { code: "forbidden" });
		assert.equal((await until(bot.chat, () => true, ctx)).selected, MAIN);
		await as(guest, async (other) => {
			const theirs = await other.get(SessionBot, a);
			assert.equal(await until(theirs.editable, () => true, other), false);
			await assert.rejects(theirs.choose({ bot: MAIN }, other), { code: "forbidden" });
			await group.unsetRole({ party }, ctx);
			await until(theirs.state, (state) => state.kind !== "live", within("revoked", other));
		});
		assert.deepEqual(await open(), a);
		const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "move")!;
		await root.archiveWorkspace({ workspace: topic.session, archived: true }, ctx);
		await root.archiveWorkspace({ workspace: topic.session, archived: false }, ctx);
		assert.deepEqual(await open(), a);
	});
});

it("群内副本有自己的身份，不含个人指令和模型，只能选择本群成员", async (t) => {
	const { server, me, as } = await setup();
	t.after(() => server.close(context));
	await as(me, async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const original = await bots.save(
			{
				profile: {
					...blank,
					name: "Review",
					role: "Review proposals",
					instructions: "private",
					memory: "保密",
					opening: "Hi",
				},
				revision: 0,
			},
			ctx,
		);
		const input = { name: "Group", bots: [original.bot], model: null };
		const first = await bots.createRoom(input, ctx);
		const second = await bots.createRoom(input, ctx);
		const a = await ctx.get(SessionBot, first);
		const b = await ctx.get(SessionBot, second);
		const chat = await until(a.chat, () => true, ctx);
		assert.equal(chat.group, true);
		assert.equal(chat.members.length, 1);
		assert.notEqual(chat.selected, original.bot);
		assert.notEqual(chat.selected, (await until(b.chat, () => true, ctx)).selected);
		const copy = chat.members[0]!;
		assert.equal(copy.role, original.profile.role);
		assert.ok(!("memory" in copy || "instructions" in copy || "model" in copy || "opening" in copy));
		await assert.rejects(a.choose({ bot: original.bot }, ctx), { code: "invalid" });
		await assert.rejects(a.choose({ bot: MAIN }, ctx), { code: "invalid" });
		await assert.rejects(bots.createRoom({ ...input, bots: [MAIN, MAIN] }, ctx), { code: "invalid" });
		await assert.rejects(bots.createRoom({ ...input, name: " " }, ctx), { code: "invalid" });
	});
});

it("跨重启复用个人主聊天，真正删除后允许重新打开", async (t) => {
	const initial = await setup();
	let server = initial.server;
	t.after(() => server.close(context));
	const { me, as } = initial;
	const saved = await as(me, async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const item = await bots.save({ profile: { ...blank, name: "Research" }, revision: 0 }, ctx);
		const main = await bots.start({ kind: "home", bot: item.bot, model: null }, ctx);
		return { item, main };
	});
	server = await server.restart(context);
	const client = await server.client(me, context);
	await client.root(async (ctx) => {
		const bots = await ctx.get(Bots, {});
		const start = () => bots.start({ kind: "home", bot: saved.item.bot, model: null }, ctx);
		assert.deepEqual((await until(bots.profiles, () => true, ctx)).rows, [saved.item]);
		assert.deepEqual(await start(), saved.main);
		const store = await thingsStore(server.host, context);
		await server.host.root(async (c) => {
			await store.removeWorkspace({ workspace: saved.main.session }, c);
		}, context);
		assert.notEqual((await start()).session, saved.main.session);
	}, context);
});

it("两个页面同时创建同名 Bot 时只有一份个人资料", async (t) => {
	const { server, me, as } = await setup();
	t.after(() => server.close(context));
	const save = (name: string) =>
		as(me, async (ctx) => (await ctx.get(Bots, {})).save({ profile: { ...blank, name }, revision: 0 }, ctx));
	const results = await Promise.allSettled([save("Tasks"), save("  tasks ")]);
	assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
	const rejected = results.find((result) => result.status === "rejected");
	assert.equal(rejected?.reason.code, "invalid");
	await as(me, async (ctx) => {
		const own = await ctx.get(Bots, {});
		assert.equal((await until(own.profiles, () => true, ctx)).rows.length, 1);
	});
});

it("专用共享机与用途未声明的实例保留群内 Bot，机主也不能新建个人 Bot", async (t) => {
	const before = process.env.HOOTY_INSTANCE_PURPOSE;
	t.after(() => {
		if (before === undefined) delete process.env.HOOTY_INSTANCE_PURPOSE;
		else process.env.HOOTY_INSTANCE_PURPOSE = before;
	});
	for (const purpose of ["shared", ""]) {
		process.env.HOOTY_INSTANCE_PURPOSE = purpose;
		const { server, me, as } = await setup();
		t.after(() => server.close(context));
		await as(me, async (ctx) => {
			const bots = await ctx.get(Bots, {});
			await assert.rejects(bots.save({ profile: { ...blank, name: "私人" }, revision: 0 }, ctx), {
				code: "forbidden",
			});
			await assert.rejects(bots.start({ bot: MAIN, kind: "topic", model: null }, ctx), { code: "forbidden" });
			const room = await bots.createRoom({ name: "协作", bots: [MAIN], model: null }, ctx);
			const control = await ctx.get(SessionBot, room);
			assert.equal((await until(control.chat, () => true, ctx)).group, true);
		});
	}
});
