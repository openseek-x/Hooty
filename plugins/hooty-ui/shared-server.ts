// 只使用原处有效读者。不按名字跨会话查询，发给工作进程的名单不拼进模型输入。
import {
	allow,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	type Party,
	type PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { callerKey, People, RolePersons, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { BotStore } from "./bot-store.ts";
import { resolvedSubject } from "./bot-work.ts";
import { unavailable } from "./bot-work-store.ts";
import type { Participant } from "./bots.ts";
import { proposal, sameAudience } from "./room-mentions.ts";
import { Reads } from "./room-server.ts";
import { paper, RoomStore, stale } from "./room-store.ts";
import { type SharedCard, SharedDesk, sharedBots } from "./shared-work.ts";

type Scope = Ctx<PiRoamPrincipal>;
export async function readers(ctx: Scope, session: SessionId, rows: readonly { party: Party }[]) {
	// 直接授权按本处名单取。存在继承群组时，成员可能没有个人授权行，逐个按真实会话访问权相交。
	const ids = rows.some((r) => r.party.kind === "group")
		? await until((await ctx.get(RolePersons, { workspace: PI_WORKSPACE })).persons, () => true, ctx)
		: rows.flatMap(({ party }) => (party.kind === "person" ? [party.person] : []));
	if (!ids.length) return [];
	const directory = await ctx.get(People, {});
	const people: Participant[] = [];
	for (let i = 0; i < ids.length; i += 64) {
		const persons = ids.slice(i, i + 64);
		const page = await directory.persons.ofIds.page({ persons }, persons.length, ctx);
		const readable = await Promise.all(
			page.items.map(
				async (p) => await until((await ctx.get(Reads, { session, person: p.person })).read, () => true, ctx),
			),
		);
		people.push(...page.items.filter((_, i) => readable[i]));
	}
	return people;
}
export async function sharedPeople(ctx: Scope, session: SessionId, person: PersonId) {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const thing = access.answer.value?.agentThing;
	if (!thing) return;
	const scope = await ctx.get(ShareList, { workspace: session, thing });
	const list = await until(scope.list, () => true, ctx);
	const binding = (await (await ctx.get(BotStore, {})).bindings.one.page({ session }, 1, ctx)).items[0];
	if (binding?.home || binding?.chat.group || personal(list.rows, person, session)) return;
	if ((await (await ctx.get(RoomStore, {})).rooms.one.page({ session }, 1, ctx)).items.length) return;
	const people = await readers(ctx, session, list.rows);
	const current = await until(scope.list, () => true, ctx);
	const answer = access.answer.value;
	if (
		answer?.ticks.includes("send") &&
		answer.ticks.includes("read") &&
		people.some((p) => p.person === person) &&
		!personal(current.rows, person, session)
	)
		return people;
}
export function sharedProposal(people: Participant[], person: PersonId, text: string) {
	const author = people.find((p) => p.person === person);
	if (!author) return;
	const offer = proposal({ people, bots: sharedBots, team: true }, author, text);
	if (offer) return { author, ...offer };
}
export async function offerShared(
	ctx: Scope,
	session: SessionId,
	person: PersonId,
	entry: number,
	text: string,
	expected: Participant[],
) {
	const subject = resolvedSubject(text);
	if (subject) {
		if (expected.some((p) => p.person === person) && (await sharedPeople(ctx, session, person)))
			await (await ctx.get(RoomStore, {})).offerShared({ session, person, entry, subject }, ctx);
		return;
	}
	const offer = sharedProposal(expected, person, text);
	if (!offer) return;
	const people = await sharedPeople(ctx, session, person);
	if (!people || !sameAudience({ people, bots: sharedBots }, offer)) return;
	const card: SharedCard = {
		entry,
		source: text,
		ticket: uuidv7(),
		author: person,
		bot: offer.bot,
		state: offer.state,
		mentions: offer.mentions,
		text: offer.text,
	};
	await (await ctx.get(RoomStore, {})).offerShared({ session, card }, ctx);
}
export function serveShared(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		SharedDesk,
		({ session }, principal, { person, thing }, self) => {
			const store = self.get(RoomStore, {});
			const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
			const cards = self.list("cards", [[store.cards.in, { session }]], { first: 40 });
			const notes = self.list("paper", [[store.lines.in, { session, lane: paper }]], { first: 40 });
			const scope = self.get(ShareList, { workspace: session, thing }).list;
			const send = self.derive(
				[access, scope],
				([a, list]) => !!a?.ticks.includes("send") && !personal(list.rows, person, session),
			);
			const restricted = self.liveQuery(store.readOnly.one, { session, person }, { first: 1 });
			const write = self.derive([send, restricted], ([allowed, { rows }]) => allowed && !rows.length);
			async function members(ctx: Scope) {
				if (!withTicks(await ctx.get(Workspace, { workspace: session }), "share")) throw unavailable();
				const roster = await sharedPeople(ctx, session, person);
				if (!roster) throw unavailable();
				return roster;
			}
			async function check(ctx: Scope) {
				const people = await sharedPeople(ctx, session, person);
				const author = people?.find((p) => p.person === person);
				if (!people || !author) throw unavailable();
				return { people, author };
			}
			return {
				cards: cards.value,
				paper: notes.value,
				write,
				send,
				members: async (_args, ctx) => {
					const roster = await members(ctx);
					const restricted = new Set<PersonId>();
					let page = await store.readOnly.in.page({ session }, 64, ctx);
					for (;;) {
						for (const { person } of page.items) restricted.add(person);
						if (!page.next) break;
						page = await store.readOnly.in.page({ session }, 64, ctx, { after: page.next });
					}
					return roster.map((p) => ({ ...p, write: !restricted.has(p.person) }));
				},
				paperAccess: async (access, ctx) => {
					if (!(await members(ctx)).some((p) => p.person === access.person)) throw unavailable();
					return store.paperAccess({ session, access }, ctx);
				},
				more: ({ lane }, ctx) => (lane === "cards" ? cards : notes).more(ctx),
				note: async (note, ctx) => {
					if (!(await until(write, () => true, ctx))) throw unavailable();
					return store.note({ session, author: (await check(ctx)).author, note }, ctx);
				},
				review: async (decision, ctx) => {
					if (decision.action === "adopt" && !(await until(write, () => true, ctx))) throw unavailable();
					const card = (await store.cards.one.page({ session, entry: decision.entry }, 1, ctx)).items[0];
					const { people, author } = await check(ctx);
					if (!card || !sameAudience({ people, bots: sharedBots }, card)) throw stale();
					return store.decideShared({ session, author, decision }, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: person required"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
				const binding = self.liveQuery(self.get(BotStore, {}).bindings.one, { session }, { first: 1 });
				const person = principal.person;
				const room = self.liveQuery(self.get(RoomStore, {}).rooms.one, { session }, { first: 1 });
				return self.derive([access, binding, room], ([answer, { rows }, current]) =>
					answer?.ticks.includes("read") && !current.rows.length && !rows[0]?.chat.group && !rows[0]?.home
						? allow({ person, thing: answer.agentThing })
						: deny("hooty: no shared session access"),
				);
			},
		},
	);
}

/** 包含继承、直接授权和提权。遇到群组不猜实际成员，一律按共享处理。 */
export function personal(parties: readonly { party: Party }[], person: PersonId, session: SessionId) {
	return (
		parties.some(({ party }) => party.kind === "person" && party.person === person) &&
		parties.every(({ party }) =>
			party.kind === "person" ? party.person === person : party.kind === "agent" && party.session === session,
		)
	);
}
