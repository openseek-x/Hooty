// 入群与会话权限相交。授权本身不入群，所有写操作按实际调用人与实时权限处理。
import {
	allow,
	bool,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	forbidden,
	PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	type StoreSelf,
	sessionOf,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, People, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { personalInstance } from "./bot-instance.ts";
import { BotStore } from "./bot-store.ts";
import { type BotId, catalog, MAIN, type PublicBot, plan, type RoomInput, visibleBot } from "./bots.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import { Discussion, Results, RoomIndex, type RoomInfo, RoomSummary, roomParts } from "./room.ts";
import { sameAudience } from "./room-mentions.ts";
import { paper, privateLane, RoomStore, serveRoomStore, shared, stale } from "./room-store.ts";

const denied = () => forbidden("hooty: room unavailable", { message: messages.message("botRestricted") });
const accessOf = (session: SessionId, person: PersonId) => ({
	session,
	callerKey: callerKeyOf({ kind: "person", person }),
});
type Scope = Ctx<PiRoamPrincipal>;

async function sourceCheck(ctx: Scope, person: PersonId, session: SessionId) {
	const place = await ctx.get(Workspace, { workspace: session });
	const access = await ctx.get(SessionAccess, accessOf(session, person));
	if (!access.answer.value?.ticks.includes("read") || !withTicks(place, "share")) throw denied();
}

export async function createRoom(input: Static<typeof RoomInput>, person: PersonId, ctx: Scope) {
	const { name, bots, model, from, excerpt, people = [] } = input;
	const ids = [person, ...people];
	if (
		(!excerpt && !bots.length) ||
		!name.trim() ||
		new Set(ids).size !== ids.length ||
		new Set(bots).size !== bots.length ||
		(from && !people.length) ||
		(excerpt !== undefined && (!from || !excerpt.trim()))
	)
		throw stale();
	const directory = await ctx.get(People, {});
	const participants = (await directory.persons.ofIds.page({ persons: ids }, ids.length, ctx)).items;
	const author = participants.find((p) => p.person === person);
	if (!author || participants.length !== ids.length) throw denied();
	const store = await ctx.get(BotStore, {});
	const rooms = await ctx.get(RoomStore, {});
	let members: PublicBot[];
	if (from) {
		await sourceCheck(ctx, person, from);
		const original = (await rooms.rooms.one.page({ session: from }, 1, ctx)).items[0];
		if (excerpt) {
			if (original) throw denied();
			members = [
				{
					bot: uuidv7() as BotId,
					name: "共创助手",
					role: plan.role,
					approach: plan.approach,
					color: plan.color,
					mood: plan.mood,
					shape: plan.shape,
				},
			];
		} else {
			if (!original || original.people.length !== 1 || original.people[0] !== person) throw denied();
			members = bots.map((id) => {
				const copy = original.bots.find((b) => b.bot === id);
				if (!copy) throw stale();
				return { ...copy, bot: id === MAIN ? MAIN : (uuidv7() as BotId) };
			});
		}
	} else if (await personalInstance(ctx, person)) members = await store.roster({ person, selected: bots }, ctx);
	else {
		const templates = catalog([]);
		members = bots.map((bot) => {
			const item = templates.find((b) => b.bot === bot);
			if (!item) throw denied();
			return { ...visibleBot(item), bot: bot === MAIN ? MAIN : (uuidv7() as BotId) };
		});
	}
	const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "make");
	if (!root) throw denied();
	const title = `${name.trim()} · ${uuidv7().slice(-6)}`;
	const made = await root.makeWorkspace(
		{ kind: SessionWorkspace.name, name: title, input: { shared: false, ...(model ? { model } : {}) } },
		ctx,
	);
	const session = sessionOf(made.workspace);
	if (people.length) {
		const target = withTicks(await ctx.get(Workspace, { workspace: session }), "share");
		if (!target) throw denied();
		for (const id of people)
			await target.setRole({ party: { kind: "person", person: id }, role: "participant" }, ctx);
	}
	// 在全部授权成功之前，不写入摘录、Bot 资料或群记录。
	const access = await ctx.get(SessionAccess, accessOf(session, person));
	if (from) await sourceCheck(ctx, person, from);
	if (!access.answer.value?.ticks.includes("read") || !access.answer.value.ticks.includes("send")) throw denied();
	await rooms.create(
		{ session, room: { title, people: ids, bots: members }, author, excerpt: excerpt?.trim() ?? "" },
		ctx,
	);
	await store.bind(
		{
			session,
			person,
			home: "",
			chat: { group: true, members, selected: members.find((m) => m.bot === MAIN)?.bot ?? members[0]!.bot },
		},
		ctx,
	);
	return { session };
}
// 仅服务端持有其他成员的会话准入。页面只能看到显式成员与实际读权限的交集。
export const Reads = hooty.local("room-reads", {
	version: 2,
	params: { session: SessionId, person: PersonId },
	members: { read: bool(), send: bool() },
});
export function readablePeople(
	self: Pick<StoreSelf<PiRoamPrincipal>, "get" | "derive" | "liveQuery">,
	session: SessionId,
	persons: PersonId[],
) {
	const names = self.liveQuery(self.get(People, {}).persons.ofIds, { persons }, { first: persons.length });
	const access = persons.map((person) => self.get(Reads, { session, person }).read);
	const readers = self.derive(access, (answers) => persons.filter((_, i) => answers[i]));
	return self.derive([readers, names], ([active, { rows }]) =>
		active.flatMap((id) => rows.filter((row) => row.person === id)),
	);
}
function roomLabel(title: string, renamed: string | undefined) {
	if (!renamed) return title;
	const suffix = ` · ${roomParts(title).code}`;
	return renamed.endsWith(suffix) ? renamed : renamed + suffix;
}
export function serveRooms(host: FacetHost<PiRoamPrincipal>) {
	serveRoomStore(host);
	host.serve(Reads, ({ session, person }, self) => {
		const answer = self.get(SessionAccess, accessOf(session, person)).answer;
		const read = self.derive([answer], ([a]) => !!a?.ticks.includes("read"));
		return { read, send: self.derive([read, answer], ([ok, a]) => ok && !!a?.ticks.includes("send")) };
	});
	host.serve(
		RoomIndex,
		(_params, _p, { person }, self) => {
			const entries = self.list("passes", [[self.get(RoomStore, {}).passes.mine, { person }]], { first: 12 });
			return { passes: entries.value, more: (ctx) => entries.more(ctx) };
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person" ? allow({ person: principal.person }) : deny("hooty: person required"),
				),
		},
	);
	host.serve(
		RoomSummary,
		(_params, _p, { session, person }, self) => {
			const store = self.get(RoomStore, {});
			const allowed = self.get(Reads, { session, person }).read;
			const place = self.get(Workspace, { workspace: session }).info;
			const room = self.liveQuery(store.rooms.one, { session }, { first: 1 });
			const active = self.derive([allowed], ([read]) => ({ session, lane: read ? shared : "" }));
			const recent = self.liveQuery(store.lines.in, active, { first: 1 });
			return {
				item: self.derive([allowed, place, room, recent], ([read, info, { rows }, last]) => {
					if (!read || !info.present || !rows[0]) return null;
					const preview = last.rows[0];
					const hidden = preview?.kind === "offer" && preview.state === "dismissed";
					return {
						session,
						title: roomLabel(rows[0].title, info.name),
						preview:
							!hidden && preview?.text ? preview.text.slice(0, 100) : rows[0].bots.map((b) => b.name).join("、"),
					};
				}),
			};
		},
		{
			admit: ({ ticket }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: person required"));
				const person = principal.person;
				const target = self.liveQuery(self.get(RoomStore, {}).targets.one, { person, ticket }, { first: 1 });
				return self.derive([target], ([{ rows }]) =>
					rows[0] ? allow({ session: rows[0].session, person }) : deny("hooty: no room entry"),
				);
			},
		},
	);
	host.serve(
		Discussion,
		({ session }, _principal, { people: ids, person }, self) => {
			const store = self.get(RoomStore, {});
			const info = self.derive(
				[
					readablePeople(self, session, ids),
					self.liveQuery(store.rooms.one, { session }, { first: 1 }),
					self.get(SessionAccess, accessOf(session, person)).answer,
					self.get(Workspace, { workspace: session }).info,
					self.liveQuery(store.readOnly.in, { session }, { first: ids.length }),
				],
				([people, { rows }, answer, place, restrictions]): RoomInfo => {
					const readOnly = restrictions.rows.map((r) => r.person);
					const send = !!rows[0] && !!answer?.ticks.includes("send");
					return {
						title: roomLabel(rows[0]?.title ?? "", place.present ? place.name : undefined),
						me: person,
						people,
						bots: rows[0]?.bots ?? [],
						team: ids.length > 1,
						send,
						write: send && !readOnly.includes(person),
						editBots: !!answer?.ticks.includes("configure"),
						readOnly: readOnly.filter((id) => people.some((p) => p.person === id)),
					};
				},
			);
			async function scope(ctx: Scope, write = false) {
				const now = await until(info, () => true, ctx);
				const author = now.people.find((p) => p.person === person);
				if (!author || !now.send || (write && !now.write)) throw denied();
				return { session, author, info: now };
			}
			const lists = {
				thread: self.list("thread", [[store.lines.in, { session, lane: shared }]], { first: 40 }),
				branch: self.list("branch", [[store.lines.in, { session, lane: privateLane(person) }]], { first: 40 }),
				paper: self.list("paper", [[store.lines.in, { session, lane: paper }]], { first: 40 }),
			};
			return {
				info,
				thread: lists.thread.value,
				branch: lists.branch.value,
				paper: lists.paper.value,
				more: ({ lane }, ctx) => lists[lane].more(ctx),
				send: async (send, ctx) => store.send({ ...(await scope(ctx)), send }, ctx),
				recall: async (recall, ctx) => {
					const { author } = await scope(ctx);
					return store.recall({ session, person: author.person, recall }, ctx);
				},
				saveBot: async (member, ctx) => {
					const now = await until(info, () => true, ctx);
					if (
						member.kind === "edit"
							? !now.editBots
							: !withTicks(await ctx.get(Workspace, { workspace: session }), "share")
					)
						throw denied();
					return store.saveBot({ session, member }, ctx);
				},
				paperAccess: async (access, ctx) => {
					if (!withTicks(await ctx.get(Workspace, { workspace: session }), "share")) throw denied();
					if (!(await until(info, () => true, ctx)).people.some((p) => p.person === access.person)) throw stale();
					return store.paperAccess({ session, access }, ctx);
				},
				removeBot: async (remove, ctx) => {
					if (!withTicks(await ctx.get(Workspace, { workspace: session }), "share")) throw denied();
					return store.removeBot({ session, remove }, ctx);
				},
				publish: async (publish, ctx) => store.publish({ ...(await scope(ctx)), publish }, ctx),
				note: async (note, ctx) => store.note({ session, author: (await scope(ctx, true)).author, note }, ctx),
				decide: async (decide, ctx) =>
					store.decide({ ...(await scope(ctx, decide.action === "adopt")), decide }, ctx),
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: person required"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
				const current = self.liveQuery(self.get(RoomStore, {}).rooms.one, { session }, { first: 1 });
				return self.derive([access, current], ([answer, { rows }]) => {
					const room = rows[0];
					return room?.people.includes(principal.person) && answer?.ticks.includes("read")
						? allow({ people: room.people, person: principal.person, thing: answer.agentThing })
						: deny("hooty: no group access");
				});
			},
		},
	);
	host.serve(
		Results,
		({ session, job }, _p, { people: ids }, self) => {
			const readers = readablePeople(self, session, ids);
			const store = self.get(RoomStore, {});
			const reply = self.liveQuery(store.lines.one, { session, id: job }, { first: 1 });
			const current = self.liveQuery(store.rooms.one, { session }, { first: 1 });
			const source = self.derive([reply], ([{ rows }]) => {
				const row = rows[0];
				return { session, id: row?.kind === "reply" ? row.source : job };
			});
			const original = self.liveQuery(store.lines.one, source, { first: 1 });
			const senders = self.derive(
				ids.map((person) => self.get(SessionAccess, accessOf(session, person)).answer),
				(answers) => ids.filter((_, i) => answers[i]?.ticks.includes("send")),
			);
			// 领取、运行和回传共用实时权限。成员仍然可读时，发言权也可能已经被收回。
			const active = self.derive(
				[reply, original, current, readers, senders],
				([{ rows }, posts, room, people, writers]) => {
					const row = rows[0];
					const post = posts.rows[0];
					const bots = room.rows[0]?.bots;
					return (
						row?.kind === "reply" &&
						(row.state === "running" || row.state === "waiting") &&
						post?.kind === "post" &&
						post.id === row.source &&
						!!bots?.some((b) => b.bot === row.bot) &&
						writers.includes(post.author.person) &&
						people.some((p) => p.person === post.author.person) &&
						sameAudience({ people, bots }, post)
					);
				},
			);
			// 存储层额外核对来源和答复属于同一发言人、同一公开或私聊分支。
			const permitted = async (ctx: Scope) =>
				!!(await store.origin({ session, job }, ctx)) && (await until(active, () => true, ctx));
			return {
				active,
				claim: async (_args, ctx) => {
					if (await permitted(ctx)) return store.claim({ session, job }, ctx);
					await store.finish({ session, job, text: null }, ctx);
					return null;
				},
				finish: async ({ text }, ctx) =>
					store.finish({ session, job, text: text && (await permitted(ctx)) ? text : null }, ctx),
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "worker" || principal.session !== session)
					return constant(deny("hooty: only the group's worker"));
				const current = self.liveQuery(self.get(RoomStore, {}).rooms.one, { session }, { first: 1 });
				return self.derive([current], ([{ rows }]) =>
					rows[0] ? allow({ people: rows[0].people }) : deny("hooty: room unavailable"),
				);
			},
		},
	);
}
