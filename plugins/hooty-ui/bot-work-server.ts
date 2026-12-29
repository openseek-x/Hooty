// 个人文稿、来源卡和工作进程走不同准入。共享或归档后，已有页面也停止展示。
import {
	allow,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { BotStore, chatOwner } from "./bot-store.ts";
import { Discover, Discoveries, emptyPaper, FollowUp, Notebook, suggest } from "./bot-work.ts";
import { serveWorkStore, unavailable, WorkStore } from "./bot-work-store.ts";
import { MAIN } from "./bots.ts";

import { offerShared, personal } from "./shared-server.ts";
export { personal };
// 在取完所有引用后再判定。上一次可见的卡片不能证明现在可读写。
export async function writable(ctx: Ctx<PiRoamPrincipal>, session: SessionId, person: PersonId) {
	const ref = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const thing = ref.answer.value?.agentThing;
	if (!thing) return;
	const scope = await ctx.get(ShareList, { workspace: session, thing });
	const list = await until(scope.list, () => true, ctx);
	const answer = ref.answer.value;
	if (
		answer?.agentThing === thing &&
		answer.ticks.includes("read") &&
		answer.ticks.includes("send") &&
		personal(list.rows, person, session)
	)
		return thing;
}

export function serveBotWork(host: FacetHost<PiRoamPrincipal>) {
	serveWorkStore(host);
	host.serve(
		Notebook,
		({ session }, principal, { person, thing }, self) => {
			const store = self.get(WorkStore, {});
			const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
			const audience = self.get(ShareList, { workspace: session, thing }).list;
			const binding = self.liveQuery(self.get(BotStore, {}).bindings.one, { session }, { first: 1 });
			const paper = self.liveQuery(store.papers.one, { person, session }, { first: 1 });
			const allowed = self.derive([access, audience, binding], ([answer, list, { rows }]) => {
				const row = rows[0];
				if (
					!answer?.ticks.includes("read") ||
					!personal(list.rows, person, session) ||
					row?.chat.group ||
					(row && row.person !== person)
				)
					return null;
				const owner = row && chatOwner(row.home);
				return { home: owner && !owner.topic ? owner.bot : null, write: answer.ticks.includes("send") };
			});
			const author = self.derive([allowed], ([scope]) => ({ session, person: scope ? person : null }));
			return {
				bylines: self.list("bylines", [[store.bylines.mine, author]]).value,
				access: allowed,
				paper: self.derive([allowed, paper], ([scope, { rows }]) => (scope ? (rows[0] ?? emptyPaper) : null)),
				save: async (paper, ctx) => {
					if (!(await until(allowed, () => true, ctx))?.write) throw unavailable();
					return store.savePaper({ session, person, paper }, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: personal paper requires a person"));
				const answer = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
				return self.derive([answer], ([access]) =>
					access?.ticks.includes("read")
						? allow({ person: principal.person, thing: access.agentThing })
						: deny("hooty: no session access"),
				);
			},
		},
	);
	host.serve(
		Discoveries,
		(_params, _principal, { person }, self) => ({
			pending: self.list("pending", [[self.get(WorkStore, {}).pending.mine, { person }]]).value,
		}),
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person"
						? allow({ person: principal.person })
						: deny("hooty: personal discoveries require a person"),
				),
		},
	);
	host.serve(
		Discover,
		({ ticket }, principal, { person, session, thing, entry }, self) => {
			const store = self.get(WorkStore, {});
			const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
			const audience = self.get(ShareList, { workspace: session, thing }).list;
			const row = self.liveQuery(store.offers.one, { session, entry }, { first: 1 });
			const allowed = self.derive([access, audience], ([answer, list]) =>
				answer?.agentThing === thing && answer.ticks.includes("read") && personal(list.rows, person, session)
					? { write: answer.ticks.includes("send") }
					: null,
			);
			return {
				card: self.derive([allowed, row], ([scope, { rows }]) => {
					const item = rows[0];
					return scope && item?.ticket === ticket && item.suggestion
						? { session, suggestion: item.suggestion, write: scope.write }
						: null;
				}),
				review: async (review, ctx) => {
					// 主聊天的归属创建后不可改。按真实会话绑定取目标，不接受页面提供的 Bot 编号。
					const bots = await ctx.get(BotStore, {});
					const target = (await bots.bindings.one.page({ session: review.home }, 1, ctx)).items[0];
					const owner = target && chatOwner(target.home);
					if (!owner || owner.topic || target.person !== person) throw unavailable();
					if (!(await writable(ctx, review.home, person)) || !(await until(allowed, () => true, ctx))?.write)
						throw unavailable();
					return store.review({ session, entry, person, ticket, target: owner.bot, review }, ctx);
				},
			};
		},
		{
			admit: ({ ticket }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: personal suggestion requires a person"));
				const person = principal.person;
				const origin = self.liveQuery(self.get(WorkStore, {}).origins.one, { person, ticket }, { first: 1 });
				return self.derive([origin], ([{ rows }]) =>
					rows[0] ? allow({ person, ...rows[0] }) : deny("hooty: no suggestion access"),
				);
			},
		},
	);
	host.serve(
		FollowUp,
		({ session }, _principal, _admission, self) => {
			const store = self.get(WorkStore, {});
			const bots = self.get(BotStore, {});
			const binding = self.liveQuery(bots.bindings.one, { session }, { first: 1 });
			return {
				offer: async ({ author: person, selected, name, text, entry, shared }, ctx) => {
					if (shared) {
						if (selected === MAIN && text) await offerShared(ctx, session, person, entry, text, shared);
						return null;
					}
					const current = (await until(binding, () => true, ctx)).rows[0];
					if (
						current?.chat.group ||
						(current && current.person !== person) ||
						(current?.chat.selected ?? MAIN) !== selected
					)
						return null;
					if (!(await writable(ctx, session, person))) return null;
					const owner = current && chatOwner(current.home);
					const byline = selected !== MAIN && name ? { entry, bot: selected, name } : null;
					let suggestion = null;
					if (text && (!owner || owner.bot === selected)) {
						if (selected === MAIN) {
							const roster = owner ? [] : await bots.roster({ person }, ctx);
							suggestion = suggest(text, selected, roster, !!owner) ?? null;
						} else {
							const { profile } = await bots.profile({ person, bot: selected }, ctx);
							suggestion =
								suggest(text, selected, [{ bot: selected, approach: profile.approach }], !!owner) ?? null;
						}
					}
					if (!suggestion && !byline) return null;
					const thing = await writable(ctx, session, person);
					if (!thing) return null;
					return store.offer({ session, person, entry, thing, byline, suggestion }, ctx);
				},
				withdraw: (range, ctx) => store.withdraw({ session, range }, ctx),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("hooty: only the source worker may report a turn"),
				),
		},
	);
}
