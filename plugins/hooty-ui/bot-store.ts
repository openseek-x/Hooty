// 按人存 Bot，按会话存回答者和群成员。普通会话不占用 Bot 的主聊天。
import {
	and,
	arr,
	BACKGROUND_CONTEXT,
	type Context,
	eq,
	evolveTable,
	type FacetHost,
	inArray,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	opt,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	type Static,
	type StoreSelf,
	str,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { People, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BOT_LIMIT,
	Bot,
	BotId,
	Chat,
	catalog,
	folded,
	MAIN,
	mainBot,
	PublicBot,
	SaveBot,
	StoredProfile,
	starters,
	visibleBot,
} from "./bots.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

const key = { person: PersonId, bot: BotId };
export const ProfilesV1 = hooty.table("bot-profiles", {
	version: 1,
	columns: { ...key, folded: str(), revision: int(), profile: json(StoredProfile, { version: 1 }) },
	key: ["person", "bot"],
	indexes: { by_name: ["person", "folded"] },
});
// 老资料默认没有记忆。独立列不改变已有的资料 JSON，也不进入公开副本。
const Profiles = evolveTable(ProfilesV1, (t) => t.add("memory", str({ default: "" })));
function personalBot({
	bot,
	revision,
	profile,
	memory,
}: {
	bot: BotId;
	revision: number;
	profile: Bot["profile"];
	memory?: string;
}): Bot {
	return { bot, revision, profile: memory ? { ...profile, memory } : profile };
}
// 个人话题保留创建时的 Bot 身份，不占用主聊天的唯一位置。Bot 编号仅有内置常量和 UUID。
const topicPrefix = "topic:";
export const topicKey = (bot: BotId) => topicPrefix + bot;
export function chatOwner(key: string) {
	if (!key) return null;
	const topic = key.startsWith(topicPrefix);
	return { bot: (topic ? key.slice(topicPrefix.length) : key) as BotId, topic };
}
const SessionRows = hooty.table("bot-sessions", {
	version: 1,
	columns: { session: SessionId, person: PersonId, home: str(), chat: json(Chat, { version: 1 }) },
	key: ["session"],
	indexes: { by_home: ["person", "home"] },
});
const Binding = obj({ session: SessionId, person: PersonId, home: str(), chat: Chat });
export type Binding = Static<typeof Binding>;
export const BotStore = hooty.local("bot-store", {
	version: 4,
	params: {},
	members: {
		profiles: queries(Bot, { mine: obj({ person: union([PersonId, nul()]) }) }),
		bindings: queries(Binding, { one: obj({ session: SessionId }) }),
		profile: method(obj(key), Bot),
		roster: method(obj({ person: PersonId, selected: opt(arr(BotId, { min: 1, max: BOT_LIMIT })) }), arr(PublicBot)),
		save: method(obj({ person: PersonId, edit: SaveBot, creation: opt(BotId) }), Bot),
		home: method(obj(key), union([SessionId, nul()])),
		bind: method(Binding),
		choose: method(obj({ person: PersonId, session: SessionId, bot: BotId, previous: opt(BotId) })),
		forget: method(obj({ person: PersonId })),
		removed: method(obj({ session: SessionId })),
	},
});

export const changed = () =>
	invalid("args", "hooty: bot changed or is no longer available", { message: messages.message("botChanged") });
const duplicate = () => invalid("args", "hooty: duplicate bot name", { message: messages.message("botDuplicate") });
const homeOf = (person: PersonId, bot: BotId) =>
	query(SessionRows).where((row) => and(eq(row.person, person), eq(row.home, bot)));
function initial(bot: BotId) {
	return bot === MAIN ? mainBot : starters.find((item) => item.bot === bot);
}

export function retention(
	self: StoreSelf<PiRoamPrincipal>,
	forget: (key: { person: PersonId }, ctx: Context) => Promise<null>,
	removed: (key: { session: SessionId }, ctx: Context) => Promise<null>,
) {
	const people = self.get(People, {});
	const things = self.get(Things, {});
	// 人员与会话删除回调可能先于已经开始的写入，写后再核对一次。
	return async (person: PersonId, session?: SessionId) => {
		if (!(await people.named({ person }, BACKGROUND_CONTEXT))) {
			await forget({ person }, BACKGROUND_CONTEXT);
			throw changed();
		}
		if (session && !(await things.archivedOf({ workspaces: [session] }, BACKGROUND_CONTEXT)).length) {
			await removed({ session }, BACKGROUND_CONTEXT);
			throw changed();
		}
	};
}
export function serveBotStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(BotStore, (_params, self) => {
		const profiles = self.table(Profiles);
		const sessions = self.table(SessionRows);
		const things = self.get(Things, {});
		const forget = ({ person }: { person: PersonId }, ctx: Context) =>
			self.tx(async (tx) => {
				tx.deleteWhere(profiles, (row) => eq(row.person, person));
				tx.deleteWhere(sessions, (row) => eq(row.person, person));
				return null;
			}, ctx);
		const removed = ({ session }: { session: SessionId }, ctx: Context) =>
			self.tx(async (tx) => {
				tx.delete(sessions, { session });
				return null;
			}, ctx);
		const retained = retention(self, forget, removed);
		return {
			forget,
			removed,
			profiles: self.queries(
				profiles,
				{
					reads: ["bot", "revision", "profile", "memory"],
					map: personalBot,
				},
				{
					// 联合主键的账号前缀，按稳定编号排序。
					mine: ({ person }) =>
						query(Profiles)
							.where((row) => (person ? eq(row.person, person) : inArray(row.person, [])))
							.orderBy((row) => row.bot, "asc"),
				},
			),
			bindings: self.queries(
				sessions,
				{ map: (row) => row },
				{
					// 只读当前会话的主键。
					one: ({ session }) => query(SessionRows).where((row) => eq(row.session, session)),
				},
			),
			profile: ({ person, bot }, ctx) =>
				self.tx(async (tx) => {
					const row = (await tx.get(profiles, { person, bot })) ?? initial(bot);
					if (!row) throw changed();
					return personalBot(row);
				}, ctx),
			roster: ({ person, selected }, ctx) =>
				self.tx(async (tx) => {
					const mine = query(Profiles)
						.where((r) => (selected ? and(eq(r.person, person), inArray(r.bot, selected)) : eq(r.person, person)))
						.orderBy((r) => r.bot, "asc");
					const page = await tx.page(profiles, mine, BOT_LIMIT);
					const all = catalog(page.items);
					if (!selected) return all.slice(1, BOT_LIMIT + 1).map(visibleBot);
					const byId = new Map(all.map((item) => [item.bot, item]));
					return selected.map((bot) => {
						const item = byId.get(bot);
						if (!item) throw changed();
						return { ...visibleBot(item), bot: bot === MAIN ? MAIN : (uuidv7() as BotId) };
					});
				}, ctx),
			save: async ({ person, edit, creation }, ctx) => {
				const { memory = "", ...profile } = {
					...edit.profile,
					name: edit.profile.name.trim(),
					role: edit.profile.role.trim(),
				};
				const name = folded(profile.name);
				if (!name) throw invalid("args", "hooty: missing bot name", { message: messages.message("botEmpty") });
				if (name === folded(mainBot.profile.name)) throw duplicate();
				// 只在服务端创建时分配标识，同名检查与版本比较都在同一写事务内。
				const bot = edit.bot ?? creation ?? (uuidv7() as BotId);
				const saved = await self.tx(async (tx) => {
					const old = (await tx.get(profiles, { person, bot })) ?? initial(bot);
					if (creation && old) return personalBot(old);
					if (bot === MAIN || (edit.bot !== undefined && !old) || (old?.revision ?? 0) !== edit.revision)
						throw changed();
					const match = query(Profiles).where((row) => and(eq(row.person, person), eq(row.folded, name)));
					const existing = (await tx.page(profiles, match, 1)).items[0];
					if (existing && existing.bot !== bot) throw duplicate();
					for (const base of starters) {
						if (
							base.bot !== bot &&
							folded(base.profile.name) === name &&
							!(await tx.get(profiles, { person, bot: base.bot }))
						)
							throw duplicate();
					}
					const item = { bot, revision: edit.revision + 1, profile, memory };
					tx.put(profiles, { ...item, person, folded: name });
					return personalBot(item);
				}, ctx);
				await retained(person);
				return saved;
			},
			home: async ({ person, bot }, ctx) => {
				const session = await self.tx(
					async (tx) => (await tx.page(sessions, homeOf(person, bot), 1)).items[0]?.session ?? null,
					ctx,
				);
				if (!session) return null;
				// 永久删除与下一次打开可紧邻发生，回调尚未到达时只回收已确认不存在的绑定。
				const places = await things.archivedOf({ workspaces: [session] }, ctx);
				if (places.length) return session;
				await removed({ session }, ctx);
				return null;
			},
			bind: async (row, ctx) => {
				await self.tx(async (tx) => {
					if (
						row.home === row.chat.selected &&
						(await tx.page(sessions, homeOf(row.person, row.chat.selected), 1)).items.length
					)
						throw changed();
					if (await tx.get(sessions, { session: row.session })) throw changed();
					tx.put(sessions, row);
					return null;
				}, ctx);
				await retained(row.person, row.session);
				return null;
			},
			choose: async ({ person, session, bot, previous }, ctx) => {
				await self.tx(async (tx) => {
					const old = await tx.get(sessions, { session });
					if (old?.chat.selected !== previous) throw changed();
					if (old?.chat.group) {
						if (!old.chat.members.some((item) => item.bot === bot)) throw changed();
						tx.update(sessions, { session }, { chat: { ...old.chat, selected: bot } });
					} else {
						if (old && old.person !== person) throw changed();
						if (!initial(bot) && !(await tx.get(profiles, { person, bot }))) throw changed();
						const chat = { selected: bot, group: false, members: [] };
						if (old) tx.update(sessions, { session }, { chat });
						else tx.put(sessions, { session, person, home: "", chat });
					}
					return null;
				}, ctx);
				await retained(person, session);
				return null;
			},
		};
	});
}
