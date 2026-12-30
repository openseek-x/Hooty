// 进度按来源鉴权，执行只接受本会话的工作进程。名单和权限随宿主授权变化。
import {
	allow,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { BotStore } from "./bot-store.ts";
import { personal, writable } from "./bot-work-server.ts";
import { WorkStore } from "./bot-work-store.ts";
import { MAIN } from "./bots.ts";
import { CliStore } from "./cli-store.ts";
import {
	active,
	discovery,
	individual,
	inRoom,
	newWork,
	PersonalDispatch,
	planWork,
	progress,
	RunDispatch,
	retryable,
	WorkItem,
} from "./dispatch.ts";
import { sameAudience, sameRecipients } from "./room-mentions.ts";
import { Reads, readablePeople } from "./room-server.ts";
import { RoomStore, stale } from "./room-store.ts";

import { sharedPeople, sharedProposal } from "./shared-server.ts";
import { sharedBots } from "./shared-work.ts";

const access = (session: SessionId, person: PersonId) => ({
	session,
	callerKey: callerKeyOf({ kind: "person", person }),
});
const denied = () => forbidden("hooty: dispatch unavailable");

export function serveDispatch(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		PersonalDispatch,
		({ session }, _p, _a, self) => {
			const store = self.get(RoomStore, {});
			const bots = self.get(BotStore, {});
			const current = self.liveQuery(bots.bindings.one, { session }, { first: 1 });
			return {
				read: async ({ author, entry, shared }, ctx) => {
					const job = (await store.assignments.one.page({ session, id: `${shared ? "s" : "p"}${entry}` }, 1, ctx))
						.items[0];
					return job?.mode === "personal" &&
						job.owner === author &&
						(shared ? await sharedPeople(ctx, session, author) : await writable(ctx, session, author))
						? job
						: null;
				},
				prepare: async ({ author, entry, question, shared, expected }, ctx) => {
					if (shared) {
						const people = await sharedPeople(ctx, session, author);
						if (!people) return null;
						const mode = expected ? "discovery" : "personal";
						const steps = planWork(question, sharedBots, mode);
						if (!steps.length) return null;
						const offer = expected && sharedProposal(expected, author, question);
						if (mode === "discovery" && (!offer || !sameAudience({ people, bots: sharedBots }, offer)))
							return null;
						const targets = offer?.mentions ?? [];
						const recipients = targets.map((id) => people.find((p) => p.person === id)!.name);
						const id = `s${entry}`;
						return store.prepare(
							{
								session,
								job: newWork(
									{
										id,
										mode,
										owner: author,
										targets,
										recipients,
										entry,
										question,
										answer: uuidv7(),
										...(offer ? { reminder: offer.text } : {}),
									},
									steps,
								),
							},
							ctx,
						);
					}
					const binding = (await until(current, () => true, ctx)).rows[0];
					if (binding && (binding.person !== author || binding.chat.group || binding.chat.selected !== MAIN))
						return null;
					if (!(await writable(ctx, session, author))) return null;
					const mode = discovery(question) ? "discovery" : "personal";
					const steps = planWork(question, await bots.roster({ person: author }, ctx), mode);
					if (!steps.length) return null;
					const id = `p${entry}`;
					return store.prepare(
						{
							session,
							job: newWork({ id, mode, owner: author, targets: [], entry, question, answer: uuidv7() }, steps),
						},
						ctx,
					);
				},
				withdraw: async (range, ctx) => {
					await (await ctx.get(CliStore, {})).withdraw({ session, range }, ctx);
					return store.withdraw({ session, range }, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("hooty: source worker only"),
				),
		},
	);

	host.serve(
		WorkItem,
		({ session, id }, principal, { person, group, thing, owner, people: ids }, self) => {
			const store = self.get(RoomStore, {});
			const viewer = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
			const source = self.liveQuery(store.assignments.one, { session, id }, { first: 1 });
			const scope = self.get(ShareList, { workspace: session, thing }).list;
			const room = group ? self.liveQuery(store.rooms.one, { session }, { first: 1 }) : constant({ rows: [] });
			const sender = self.get(Reads, { session, person: owner }).send;
			const readers = ids.length ? readablePeople(self, session, ids) : constant([]);
			const original = group
				? self.liveQuery(store.lines.one, { session, id }, { first: 1 })
				: constant({ rows: [] });
			const view = self.derive(
				[source, viewer, scope, room, sender, readers, original],
				([{ rows }, rights, list, current, author, people, posts]) => {
					const job = rows[0];
					if (
						!job ||
						!job.steps.length ||
						job.mode === "suggestion" ||
						job.state === "withdrawn" ||
						!rights?.ticks.includes("read")
					)
						return null;
					if (
						group
							? job.mode !== "reply" || !inRoom(job, current.rows[0]?.bots ?? [])
							: job.mode !== "personal" ||
								(job.id.startsWith("s")
									? personal(list.rows, person, session)
									: job.owner !== person || !personal(list.rows, person, session))
					)
						return null;
					return {
						progress: progress(job),
						stop: active(job) && rights.ticks.includes("stop"),
						retry:
							retryable(job) &&
							rights.ticks.includes("send") &&
							job.owner === owner &&
							author &&
							sameRecipients(
								{ people, bots: current.rows[0]?.bots ?? sharedBots },
								job,
								posts.rows[0]?.kind === "post" && posts.rows[0].structured,
							),
					};
				},
			);
			return {
				view,
				act: async (action, ctx) => {
					const now = await until(view, () => true, ctx);
					if (action.id !== id || !now?.[action.action]) throw denied();
					const next = await store.change({ session, id, change: action }, ctx);
					if (!next) throw stale();
					return null;
				},
			};
		},
		{
			admit: ({ session, id }, principal, self) => {
				if (principal.kind !== "person") return constant(deny("hooty: person required"));
				const person = principal.person;
				const rights = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
				const room = self.liveQuery(self.get(RoomStore, {}).rooms.one, { session }, { first: 1 });
				const source = self.liveQuery(self.get(RoomStore, {}).assignments.one, { session, id }, { first: 1 });
				return self.derive([rights, room, source], ([answer, { rows }, task]) =>
					answer?.ticks.includes("read") && (!rows[0] || rows[0].people.includes(person))
						? allow({
								person,
								thing: answer.agentThing,
								group: !!rows[0],
								owner: task.rows[0]?.owner ?? person,
								people: task.rows[0]?.targets.length ? (rows[0]?.people ?? task.rows[0].targets) : [],
							})
						: deny("hooty: no dispatch access"),
				);
			},
		},
	);

	host.serve(
		RunDispatch,
		({ session, id }, _p, { owner, people: ids, group, thing }, self) => {
			const store = self.get(RoomStore, {});
			const source = self.liveQuery(store.assignments.one, { session, id }, { first: 1 });
			const here = self.liveQuery(store.rooms.one, { session }, { first: 1 });
			const sender = self.get(SessionAccess, access(session, owner)).answer;
			const agent = self.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "agent", session }) }).answer;
			const audience = self.get(ShareList, { workspace: session, thing }).list;
			// 原群其他成员也可能中途改成相同的名字。仅在存在点名时跟随本群可读名单。
			const readers = ids.length ? readablePeople(self, session, ids) : constant([]);
			const original = group
				? self.liveQuery(store.lines.one, { session, id }, { first: 1 })
				: constant({ rows: [] });
			const permitted = self.derive(
				[source, here, sender, agent, audience, readers, original],
				([{ rows }, rooms, user, ai, list, people, posts]) => {
					const job = rows[0];
					if (!job || !user?.ticks.includes("read") || !user.ticks.includes("send") || !ai?.ticks.includes("read"))
						return false;
					if (
						!ai.ticks.includes("spawn") &&
						!(job.mode === "reply" && job.attempt === 1 && job.steps.every((s) => s.state === "waiting"))
					)
						return false;
					const room = rooms.rows[0];
					if (!group)
						return (
							!room &&
							(job.id.startsWith("s")
								? !personal(list.rows, owner, session) && sameRecipients({ people, bots: sharedBots }, job)
								: personal(list.rows, owner, session))
						);
					return (
						!!room &&
						room.people.includes(owner) &&
						(job.mode === "suggestion" ||
							(posts.rows[0]?.kind === "post" && posts.rows[0].author.person === owner)) &&
						sameRecipients(
							{ people, bots: room.bots },
							job,
							posts.rows[0]?.kind === "post" && posts.rows[0].structured,
						) &&
						inRoom(job, room.bots)
					);
				},
			);
			return {
				active: self.derive([permitted, source], ([ok, { rows }]) => ok && !!rows[0] && active(rows[0])),
				update: async (change, ctx) => {
					const ok = await until(permitted, () => true, ctx);
					const spawn = agent.value?.ticks.includes("spawn");
					const checkTargets = ok && id.startsWith("s") && !!ids.length;
					const original = checkTargets ? (await until(source, () => true, ctx)).rows[0] : undefined;
					const people = checkTargets ? await sharedPeople(ctx, session, owner) : undefined;
					const valid =
						ok &&
						(!checkTargets ||
							(!!people && !!original && sameRecipients({ people, bots: sharedBots }, original))) &&
						(spawn ||
							change.event.kind === "solo" ||
							(change.event.kind === "effect" && change.event.index === -1) ||
							change.event.kind === "claim" ||
							change.event.kind === "stop");
					const job = await store.change(
						{ session, id, change: valid ? change : { ...change, event: { kind: "discard" } } },
						ctx,
					);
					if (job?.mode === "discovery" && !id.startsWith("s") && change.event.kind === "finish" && job.summary) {
						const thing = await writable(ctx, session, owner);
						if (thing) {
							// 沿用现有的单条来源建议与文稿事务。两次写入之间发生回退时，撤下刚发布的卡片。
							const offers = await ctx.get(WorkStore, {});
							const entry = job.entry;
							await offers.offer(
								{
									session,
									entry,
									person: owner,
									thing,
									byline: null,
									suggestion: { bot: MAIN, approach: "organize", items: [job.summary], ready: true },
								},
								ctx,
							);
							if (!(await store.assignments.one.page({ session, id }, 1, ctx)).items.length)
								await offers.withdraw({ session, range: { from: entry, through: entry } }, ctx);
						}
					}
					return job?.state === "withdrawn" ? null : job;
				},
			};
		},
		{
			admit: ({ session, id }, principal, self) => {
				if (principal.kind !== "worker" || principal.session !== session)
					return constant(deny("hooty: source worker only"));
				const agent = self.get(SessionAccess, {
					session,
					callerKey: callerKeyOf({ kind: "agent", session }),
				}).answer;
				const store = self.get(RoomStore, {});
				const source = self.liveQuery(store.assignments.one, { session, id }, { first: 1 });
				const room = self.liveQuery(store.rooms.one, { session }, { first: 1 });
				return self.derive([source, agent, room], ([{ rows }, ai, current]) => {
					const task = rows[0];
					return task && ai
						? allow({
								owner: task.owner,
								people: task.targets.length ? (current.rows[0]?.people ?? task.targets) : [],
								group: !individual(task.mode),
								thing: ai.agentThing,
							})
						: deny("hooty: dispatch not found");
				});
			},
		},
	);
}
