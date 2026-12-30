// 真人从自己的工作区创建会话。页面和 worker 分开准入，个人资料随当前受众收紧。
import {
	allow,
	callerKeyOf,
	constant,
	contribute,
	deny,
	type FacetHost,
	forbidden,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	sessionOf,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, PersonsRemoved, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import type { SessionRemovedStep } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { serveBotAccess } from "./bot-access-server.ts";
import { personalInstance, requirePersonal } from "./bot-instance.ts";
import { BotStore, serveBotStore, topicKey } from "./bot-store.ts";
import { personal, serveBotWork } from "./bot-work-server.ts";
import { WorkStore } from "./bot-work-store.ts";
import { type BotId, Bots, type Chat, MAIN, type PublicBot, SessionBot, SessionBrief } from "./bots.ts";
import { serveCli } from "./cli-server.ts";
import { CliStore } from "./cli-store.ts";
import { serveDispatch } from "./dispatch-server.ts";
import { messages } from "./messages.ts";
import { createRoom, serveRooms } from "./room-server.ts";
import { RoomStore, stale } from "./room-store.ts";
import { readers, serveShared } from "./shared-server.ts";
import { sharedBots } from "./shared-work.ts";

const standard: Chat = { group: false, selected: MAIN, members: [] };
function groupChat(chat: Chat, members: PublicBot[]): Chat {
	return {
		group: true,
		members,
		selected: members.some((b) => b.bot === chat.selected) ? chat.selected : (members[0]?.bot ?? MAIN),
	};
}
const restricted = () =>
	forbidden("hooty: cannot change this session's bot", { message: messages.message("botRestricted") });

export function serveBots(host: FacetHost<PiRoamPrincipal>) {
	serveBotStore(host);
	serveBotAccess(host);
	serveCli(host);
	serveBotWork(host);
	serveRooms(host);
	serveDispatch(host);
	serveShared(host);
	contribute(host, "hooty.ui.bot-cleanup", (self) => {
		const store = self.get(BotStore, {});
		const work = self.get(WorkStore, {});
		const receipts = self.get(CliStore, {});
		const rooms = self.get(RoomStore, {});
		self.contribute(PersonsRemoved, async (persons, ctx) => {
			for (const person of persons) await store.forget({ person }, ctx);
			for (const person of persons) await work.forget({ person }, ctx);
			for (const person of persons) await rooms.forget({ person }, ctx);
			for (const person of persons) await receipts.forget({ person }, ctx);
		});
	});
	host.serve(
		Bots,
		(_params, _principal, { person }, self) => {
			const store = self.get(BotStore, {});
			const mine = self.writable(false);
			self.onLive(async (ctx) => mine.set(await personalInstance(ctx, person)));
			const viewer = self.derive([mine], ([ok]) => ({ person: ok ? person : null }));
			const profiles = self.list("profiles", [[store.profiles.mine, viewer]]);
			// 同一账号的所有页面共享此对象，重复点击等同一次打开。落库时再检查唯一归属。
			const opening = new Map<BotId, Promise<{ session: SessionId }>>();
			return {
				personal: self.derive([mine], ([value]) => value),
				profiles: profiles.value,
				save: async (edit, ctx) => {
					await requirePersonal(ctx, person);
					return store.save({ person, edit }, ctx);
				},
				start: async ({ bot, kind, model }, ctx) => {
					await requirePersonal(ctx, person);
					const start = async () => {
						const item = await store.profile({ person, bot }, ctx);
						if (kind === "home") {
							const session = await store.home({ person, bot }, ctx);
							if (session) {
								const access = await ctx.get(SessionAccess, {
									session,
									callerKey: callerKeyOf({ kind: "person", person }),
								});
								const answer = access.answer.value;
								if (!answer?.ticks.includes("read")) throw restricted();
								const scope = await ctx.get(ShareList, { workspace: session, thing: answer.agentThing });
								const audience = await until(scope.list, () => true, ctx);
								if (!personal(audience.rows, person, session))
									throw forbidden("hooty: shared home chat", { message: messages.message("botWasShared") });
								return { session };
							}
						}
						// 使用请求者本人的 Make，提交时仍由宿主校验工作区和模型。
						const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "make");
						if (!root) throw restricted();
						const chosen = item.profile.model ?? model;
						const made = await root.makeWorkspace(
							{
								kind: SessionWorkspace.name,
								name: item.profile.name,
								input: {
									shared: false,
									...(chosen ? { model: chosen } : {}),
									nameFromFirstMessage: kind === "topic",
								},
							},
							ctx,
						);
						const session = sessionOf(made.workspace);
						await store.bind(
							{
								session,
								person,
								home: kind === "home" ? bot : topicKey(bot),
								chat: { ...standard, selected: bot },
							},
							ctx,
						);
						return { session };
					};
					if (kind === "topic") return start();
					const current = opening.get(bot);
					if (current) return current;
					const pending = start();
					opening.set(bot, pending);
					try {
						return await pending;
					} finally {
						opening.delete(bot);
					}
				},
				createRoom: (input, ctx) => createRoom(input, person, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person"
						? allow({ person: principal.person })
						: deny("hooty: personal bots require a person"),
				),
		},
	);

	host.serve(
		SessionBot,
		({ session }, principal, { person, thing }, self) => {
			const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
			const share = self.get(ShareList, { workspace: session, thing }).list;
			const store = self.get(BotStore, {});
			const row = self.liveQuery(store.bindings.one, { session }, { first: 1 });
			const current = self.liveQuery(self.get(RoomStore, {}).rooms.one, { session }, { first: 1 });
			const shared = self.derive([share], ([list]) => !personal(list.rows, person, session));
			const editable = self.derive([access, shared, row, current], ([answer, multiple, { rows }, room]) => {
				if (room.rows[0] && !room.rows[0].people.includes(person)) return false;
				const binding = rows[0];
				if (!answer?.ticks.includes("configure") || !answer.ticks.includes("send")) return false;
				return binding?.chat.group === true || (!multiple && (!binding || binding.person === person));
			});
			return {
				discussion: self.derive([current], ([{ rows }]) =>
					!rows[0]
						? ("none" as const)
						: rows[0].people.includes(person)
							? ("joined" as const)
							: ("outside" as const),
				),
				shared,
				editable,
				chat: self.derive([shared, row, current], ([multiple, { rows }, room]) => {
					if (room.rows[0] && !room.rows[0].people.includes(person)) return standard;
					const binding = rows[0];
					if (binding?.chat.group && room.rows[0]) return groupChat(binding.chat, room.rows[0].bots);
					return binding && (binding.chat.group || (!multiple && binding.person === person))
						? binding.chat
						: standard;
				}),
				choose: async ({ bot }, ctx) => {
					if (!(await until(editable, () => true, ctx))) throw restricted();
					const room = (await until(current, () => true, ctx)).rows[0];
					if (!room && bot !== MAIN) await requirePersonal(ctx, person);
					if (room && !room.bots.some((b) => b.bot === bot)) throw stale();
					const previous = (await until(row, () => true, ctx)).rows[0]?.chat.selected;
					return store.choose({ person, session, bot, ...(previous ? { previous } : {}) }, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: session controls require a person"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
				return self.derive([access], ([answer]) =>
					answer?.ticks.includes("read")
						? allow({ person: principal.person, thing: answer.agentThing })
						: deny("hooty: no session access"),
				);
			},
		},
	);

	host.serve(
		SessionBrief,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(BotStore, {});
			const row = self.liveQuery(store.bindings.one, { session }, { first: 1 });
			return {
				canSend: async ({ person }, ctx) => {
					const check = await ctx.get(SessionAccess, {
						session,
						callerKey: callerKeyOf({ kind: "person", person }),
					});
					return !!check.answer.value?.ticks.includes("send");
				},
				read: async ({ ticket, person: sender, selected }, ctx) => {
					const receipt = ticket
						? (await (await ctx.get(CliStore, {})).receipts.one.page({ ticket }, 1, ctx)).items[0]
						: undefined;
					if (ticket) {
						if (
							!receipt ||
							receipt.session !== session ||
							receipt.op !== "bot run" ||
							receipt.phase === "removed" ||
							receipt.status === "withdrawn" ||
							receipt.person !== sender ||
							(selected && receipt.bot !== selected)
						)
							throw restricted();
						const rights = await ctx.get(SessionAccess, {
							session,
							callerKey: callerKeyOf({ kind: "person", person: receipt.person }),
						});
						if (!rights.answer.value?.ticks.includes("send")) throw restricted();
					}
					const requested = receipt?.bot ?? selected;
					const binding = (await until(row, () => true, ctx)).rows[0];
					if (binding?.chat.group) {
						const rooms = await ctx.get(RoomStore, {});
						const room = (await rooms.rooms.one.page({ session }, 1, ctx)).items[0];
						// 正式群聊只接受 Discussion 创建的任务。会话共享不能借主对话绕开成员名单。
						if (room && sender) throw restricted();
						const chat = room ? groupChat(binding.chat, room.bots) : binding.chat;
						return { chat: requested ? { ...chat, selected: requested } : chat, profile: null };
					}
					const agent = await ctx.get(SessionAccess, {
						session,
						callerKey: callerKeyOf({ kind: "agent", session }),
					});
					const thing = agent.answer.value?.agentThing;
					if (!thing) {
						if (binding?.home || (binding && binding.chat.selected !== MAIN) || ticket) throw restricted();
						return { chat: standard, profile: null };
					}
					const scope = await ctx.get(ShareList, { workspace: session, thing });
					const audience = await until(scope.list, () => true, ctx);
					// 普通会话没有绑定，只有唯一读者是本人时才允许使用其个人 Bot 目录。
					const owner = audience.rows.find(({ party }) => party.kind === "person")?.party;
					const person = binding?.person ?? (owner?.kind === "person" ? owner.person : undefined);
					if (!person || !personal(audience.rows, person, session)) {
						if (binding?.home && sender) throw restricted();
						if (binding?.home) return { chat: standard, profile: null };
						if (requested && !sharedBots.some((b) => b.bot === requested)) throw restricted();
						const chat =
							requested && requested !== MAIN
								? { ...standard, selected: requested, members: sharedBots }
								: standard;
						return { chat, profile: null, shared: await readers(ctx, session, audience.rows) };
					}
					if (sender && sender !== person) throw restricted();
					if (!(await personalInstance(ctx, person))) {
						if (
							binding?.home ||
							(requested && requested !== MAIN) ||
							(!requested && binding && binding.chat.selected !== MAIN)
						)
							throw restricted();
						return { chat: standard, profile: null };
					}
					const chat = requested ? { ...standard, selected: requested } : (binding?.chat ?? standard);
					const author = await ctx.get(SessionAccess, {
						session,
						callerKey: callerKeyOf({ kind: "person", person }),
					});
					const members = chat.selected === MAIN ? await store.roster({ person }, ctx) : [];
					const profile =
						chat.selected === MAIN ? null : (await store.profile({ person, bot: chat.selected }, ctx)).profile;
					const list = await until(scope.list, () => true, ctx);
					if (
						!author.answer.value?.ticks.includes("configure") ||
						!author.answer.value.ticks.includes("send") ||
						!personal(list.rows, person, session)
					) {
						if (binding?.home || chat.selected !== MAIN || ticket) throw restricted();
						return { chat: standard, profile: null };
					}
					return { chat: { ...chat, members }, profile, ...(binding?.home ? { bound: true } : {}) };
				},
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("hooty: only this session's worker can request bot instructions"),
				),
		},
	);
}

export const removeBotSession: SessionRemovedStep = async (session, ctx) => {
	await (await ctx.get(CliStore, {})).removed({ session }, ctx);
	await (await ctx.get(BotStore, {})).removed({ session }, ctx);
	await (await ctx.get(RoomStore, {})).removed({ session }, ctx);
	await (await ctx.get(WorkStore, {})).removed({ session }, ctx);
};
