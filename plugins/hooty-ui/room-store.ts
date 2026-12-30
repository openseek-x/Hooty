// 每条消息只属于一个群和一个分区。私聊只按当前成员取，带回和采纳都先占用原消息。
import {
	and,
	arr,
	bool,
	type Context,
	eq,
	evolveTable,
	type FacetHost,
	gte,
	inArray,
	int,
	invalid,
	json,
	lt,
	lte,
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
	str,
	type Tx,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { retention } from "./bot-store.ts";
import { resolvedSubject, sameSubject, Withdraw } from "./bot-work.ts";
import { BOT_LIMIT, BotId, folded, MAIN, mainBot, type PublicBot, visibleBot } from "./bots.ts";
import {
	Action,
	Assignment,
	AssignmentV1,
	AssignmentV2,
	Attempt,
	advance,
	control,
	individual,
	inRoom,
	newWork,
	planWork,
	StartDispatch,
	Update,
	WorkKey,
} from "./dispatch.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import {
	Decide,
	Definition,
	Generate,
	Line,
	LineV1,
	Note,
	PaperAccess,
	Participant,
	Pass,
	Prompt,
	Publish,
	Recall,
	RemoveBot,
	RoomInfo,
	SaveMember,
	Send,
} from "./room.ts";
import { mentioned, planTurn, sameAudience } from "./room-mentions.ts";

import { HandleCard, SharedCard } from "./shared-work.ts";

const key = { session: SessionId };
const Cards = hooty.table("shared-cards", {
	version: 1,
	columns: { ...key, entry: int(), owner: PersonId, card: json(SharedCard, { version: 1 }) },
	key: ["session", "entry"],
	indexes: { by_owner: ["owner"] },
});
const cardKey = obj({ ...key, entry: int() });
const RecordCard = union([
	obj({ ...key, card: SharedCard }),
	obj({ ...key, person: PersonId, entry: int(), subject: str() }),
]);
type Reminder = Pick<SharedCard, "bot" | "text" | "mentions" | "state">;
function completedBy(card: Reminder, person: PersonId, subject: string) {
	const line = card.text.split(" · ")[1];
	return (
		card.bot === MAIN &&
		(card.state === "ask" || card.state === "ready") &&
		card.mentions.length === 1 &&
		card.mentions[0] === person &&
		line &&
		sameSubject(line, subject)
	);
}
function repeatedReminder(before: Reminder, next: Reminder) {
	return (
		before.bot === MAIN &&
		before.text === next.text &&
		before.mentions.length === next.mentions.length &&
		before.mentions.every((person, i) => person === next.mentions[i])
	);
}
const DecideCard = obj({ ...key, author: Participant, decision: HandleCard });
const path = { ...key, lane: str() };
const Rooms = hooty.table("rooms", {
	version: 1,
	columns: { ...key, room: json(Definition, { version: 1 }) },
	key: ["session"],
});
const ReadOnly = hooty.table("room-paper-readonly", {
	version: 1,
	columns: { ...key, person: PersonId },
	key: ["session", "person"],
	indexes: { by_person: ["person"] },
});
const Links = hooty.table("room-links", {
	version: 1,
	columns: { person: PersonId, session: SessionId, ticket: str() },
	key: ["person", "ticket"],
	indexes: { by_session: ["session"] },
});
const LinksOf = obj({ person: PersonId });
const Link = obj({ person: PersonId, ticket: str() });
export const LinesV1 = hooty.table("room-lines", {
	version: 1,
	columns: { ...path, id: str(), owner: PersonId, request: str(), data: json(LineV1, { version: 1 }) },
	key: ["session", "id"],
	indexes: {
		by_lane: ["session", "lane", "id"],
		by_owner: ["owner", "lane"],
		by_request: ["session", "owner", "request"],
	},
});
// 回复可能晚于其他发言到达，按群与来源编号撤回。
// 单列精确匹配避免 SQLite 只用主键的 session 前缀遍历整群。编码两项，避免分隔符歧义。
const sourceKey = (session: SessionId, source: string) => JSON.stringify([session, source]);
const sourceOf = (session: SessionId, data: Line) =>
	data.kind === "offer" || data.kind === "reply" ? sourceKey(session, data.source) : "";
const LinesV2 = evolveTable(LinesV1, (t) =>
	t
		.add("sourceKey", str({ default: "" }))
		.rows(({ session, data }) => ({ sourceKey: sourceOf(session, data) }))
		.index("by_source", ["sourceKey"]),
);
const Lines = evolveTable(LinesV2, (t) => t.json("data", json(Line, { version: 2, migrate: (old) => old as Line })));
export const shared = "room";
export const paper = "paper";
export const privateLane = (person: PersonId) => `private:${person}`;
const history = ({ session, lane }: Static<typeof Path>) =>
	query(Lines)
		.where((r) => and(eq(r.session, session), eq(r.lane, lane)))
		.orderBy((r) => r.id, "desc");
const Path = obj(path);
const Create = obj({ ...key, room: Definition, author: Participant, excerpt: str() });
const scope = { ...key, author: Participant, info: RoomInfo };
const Write = obj({ ...scope, send: Send, explicit: opt(arr(PersonId)) });
const Retract = obj({ ...key, person: PersonId, recall: Recall });
const Save = obj({ ...key, member: SaveMember });
const SetPaper = obj({ ...key, access: PaperAccess });
function sameBot(a: PublicBot, b: PublicBot | undefined) {
	return (
		a.bot === b?.bot &&
		a.name === b.name &&
		a.role === b.role &&
		a.approach === b.approach &&
		a.color === b.color &&
		a.mood === b.mood &&
		a.shape === b.shape
	);
}
const Remove = obj({ ...key, remove: RemoveBot });
const Return = obj({ ...scope, publish: Publish });
const Act = obj({ ...scope, decide: Decide });
const Append = obj({ ...key, author: Participant, note: Note });
// 主键查本次任务，by_entry 用于撤回一段原消息，by_owner 用于人员删除。
export const AssignmentsV1 = hooty.table("assignments", {
	version: 1,
	columns: { session: SessionId, id: str(), owner: PersonId, entry: int(), job: json(AssignmentV1, { version: 1 }) },
	key: ["session", "id"],
	indexes: { by_entry: ["session", "entry"], by_owner: ["owner"] },
});
// 仅增加可选的任务说明和按事项点名快照，原任务、结果及重试身份原样沿用。
export const AssignmentsV2 = evolveTable(AssignmentsV1, (t) =>
	t.json("job", json(AssignmentV2, { version: 2, migrate: (old) => old as Static<typeof AssignmentV2> })),
);
// 旧版公开群派工只生成文字，没有在途的群工具写入。
const Assignments = evolveTable(AssignmentsV2, (t) =>
	t.json("job", json(Assignment, { version: 3, migrate: (old) => old as Assignment })),
);
const Changes = obj({ ...key, id: str(), change: union([Action, Update]) });
const Job = obj({ ...key, job: str() });
const Completion = obj({ ...key, job: str(), text: union([str(), nul()]) });
// 只持久化交接所需的编号。提交时登记，提交后启动。交接回执未知时由原工作进程或失败处理收口，不能重派。
const Delivery = hooty.job("room-delivery", {
	version: 1,
	args: obj({ session: SessionId, work: union([Attempt, obj({ jobs: arr(str()) })]) }),
	result: obj({}),
	persist: { resume: "abandon" },
});
export const RoomStore = hooty.local("room-store", {
	version: 9,
	params: {},
	members: {
		cards: queries(SharedCard, { in: obj(key), one: cardKey }),
		offerShared: method(RecordCard),
		decideShared: method(DecideCard),
		assignments: queries(Assignment, { one: WorkKey }),
		tasks: queries(WorkKey, { all: obj({}), in: obj(key) }),
		prepare: method(obj({ ...key, job: Assignment }), Assignment),
		change: method(Changes, union([Assignment, nul()])),
		withdraw: method(obj({ ...key, range: Withdraw })),
		passes: queries(Pass, { mine: LinksOf }),
		targets: queries(obj(key), { one: Link }),
		rooms: queries(Definition, { one: obj(key) }),
		lines: queries(Line, { in: Path, one: WorkKey, replies: WorkKey }),
		stopReply: method(WorkKey),
		create: method(Create),
		send: method(Write),
		recall: method(Retract),
		removeBot: method(Remove),
		saveBot: method(Save),
		paperAccess: method(SetPaper),
		readOnly: queries(LinksOf, { in: obj(key), one: obj({ ...key, person: PersonId }) }),
		publish: method(Return),
		decide: method(Act),
		note: method(Append),
		origin: method(Job, union([obj({ person: PersonId, bot: BotId, privately: bool() }), nul()])),
		claim: method(Job, union([Prompt, nul()])),
		finish: method(Completion),
		forget: method(obj({ person: PersonId })),
		removed: method(obj(key)),
	},
});
export const stale = () => invalid("args", "hooty: room changed", { message: messages.message("roomStale") });
export function serveRoomStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(RoomStore, (_params, self) => {
		const jobs = self.table(Assignments);
		const cards = self.table(Cards);
		function insert(tx: Tx, session: SessionId, job: Assignment) {
			tx.put(jobs, { session, id: job.id, entry: job.entry, owner: job.owner, job });
		}
		const rooms = self.table(Rooms);
		const readOnly = self.table(ReadOnly);
		const lines = self.table(Lines);
		const links = self.table(Links);
		const delivery = self.job(Delivery, {
			run: async ({ session, work }, ctx) => {
				if ("jobs" in work) await (await ctx.get(Generate, { session })).start(work, ctx);
				else await (await ctx.get(StartDispatch, { session })).start(work, ctx);
				return {};
			},
			finish: async (outcome, tx) => {
				if (outcome.kind === "done") return;
				const { session, work } = outcome.args;
				// 已认领的工作由 Durable 恢复。仅结束尚未交接的这一轮，不覆盖另一轮的成功记录。
				if ("jobs" in work) {
					const selected = query(Lines).where((r) => and(eq(r.session, session), inArray(r.id, work.jobs)));
					for (const { id, data } of (await tx.page(lines, selected, work.jobs.length)).items) {
						if (data.kind === "reply" && data.state === "waiting")
							tx.update(lines, { session, id }, { data: { ...data, state: "failed" } });
					}
					return;
				}
				const key = { session, id: work.id };
				const row = await tx.get(jobs, key);
				if (!row || row.job.runner) return;
				const next = advance(row.job, { attempt: work.attempt, runner: "", event: { kind: "interrupted" } });
				if (next) tx.update(jobs, key, { job: next });
			},
		});
		function put(tx: Tx, session: SessionId, lane: string, data: Line, request = "") {
			tx.put(lines, {
				session,
				lane,
				id: data.id,
				owner: data.author.person,
				request,
				sourceKey: sourceOf(session, data),
				data,
			});
		}
		function append(tx: Tx, session: SessionId, author: Participant, text: string, request = "") {
			put(tx, session, paper, { kind: "note", author, text, id: uuidv7(), mentions: [] }, request);
		}
		async function repeated(tx: Tx, session: SessionId, owner: PersonId, request: string) {
			const filter = query(Lines).where((r) =>
				and(eq(r.session, session), eq(r.owner, owner), eq(r.request, request)),
			);
			return (await tx.page(lines, filter, 1)).items[0];
		}
		const forget = ({ person }: { person: PersonId }, ctx: Context) =>
			self.tx((tx) => {
				tx.deleteWhere(jobs, (r) => eq(r.owner, person));
				tx.deleteWhere(cards, (r) => eq(r.owner, person));
				tx.deleteWhere(links, (r) => eq(r.person, person));
				tx.deleteWhere(readOnly, (r) => eq(r.person, person));
				tx.deleteWhere(lines, (r) => and(eq(r.owner, person), eq(r.lane, privateLane(person))));
				return null;
			}, ctx);
		const removed = ({ session }: { session: SessionId }, ctx: Context) =>
			self.tx((tx) => {
				tx.deleteWhere(jobs, (r) => eq(r.session, session));
				tx.deleteWhere(cards, (r) => eq(r.session, session));
				tx.delete(rooms, { session });
				tx.deleteWhere(readOnly, (r) => eq(r.session, session));
				tx.deleteWhere(links, (r) => eq(r.session, session));
				tx.deleteWhere(lines, (r) => eq(r.session, session));
				return null;
			}, ctx);
		const retained = retention(self, forget, removed);
		return {
			forget,
			removed,
			cards: self.queries(
				cards,
				{ reads: ["card"], map: (r) => r.card },
				{
					in: ({ session }: { session: SessionId }) =>
						query(Cards)
							.where((r) => eq(r.session, session))
							.orderBy((r) => r.entry, "desc"),
					one: ({ session, entry }: Static<typeof cardKey>) =>
						query(Cards).where((r) => and(eq(r.session, session), eq(r.entry, entry))),
				},
			),
			offerShared: (input, ctx) =>
				self.tx(async (tx) => {
					const { session } = input;
					// 共享会话只查看本处近期建议，按会话主键逆序读取。不能替别人结束或合并不同负责人的事项。
					const recent = query(Cards)
						.where((r) => eq(r.session, session))
						.orderBy((r) => r.entry, "desc");
					const rows = (await tx.page(cards, recent, 16)).items;
					if ("subject" in input) {
						const matches = rows.filter(
							(r) => r.entry < input.entry && completedBy(r.card, input.person, input.subject),
						);
						const item = matches[0];
						if (matches.length === 1 && item)
							tx.update(cards, { session, entry: item.entry }, { card: { ...item.card, state: "dismissed" } });
						return null;
					}
					const card = input.card;
					const entry = card.entry;
					if (rows.some((r) => r.owner === card.author && repeatedReminder(r.card, card))) return null;
					if (!(await tx.get(cards, { session, entry })))
						tx.put(cards, { session, entry, owner: card.author, card });
					return null;
				}, ctx),
			decideShared: ({ session, author, decision: { entry, ticket, action } }, ctx) =>
				self.tx(async (tx) => {
					const key = { session, entry };
					const saved = await tx.get(cards, key);
					const card = saved?.card;
					if (
						!card ||
						card.ticket !== ticket ||
						card.state === "added" ||
						card.state === "dismissed" ||
						(action === "list" && card.state !== "ask") ||
						(action === "adopt" &&
							(card.state !== "ready" || (await tx.get(readOnly, { session, person: author.person }))))
					)
						throw stale();
					if (action === "adopt") append(tx, session, author, card.text.replace(/(^|\s)@(?=\S)/gu, "$1"));
					tx.update(cards, key, {
						card: { ...card, state: action === "list" ? "ready" : action === "adopt" ? "added" : "dismissed" },
					});
					return null;
				}, ctx),
			// 主键 (session, id) 倒序分页。列目录只取主键，实际内容仍按 WorkItem 验权。
			tasks: self.queries(
				jobs,
				{ reads: ["session", "id"], map: ({ session, id }) => ({ session, id }) },
				{
					in: ({ session }: { session: SessionId }) =>
						query(Assignments)
							.where((r) => eq(r.session, session))
							.orderBy((r) => r.id, "desc"),
					all: (_args: Record<never, never>) =>
						query(Assignments)
							.orderBy((r) => r.session, "desc")
							.orderBy((r) => r.id, "desc"),
				},
			),
			assignments: self.queries(
				jobs,
				{ reads: ["job"], map: (r) => r.job },
				{
					one: ({ session, id }: Static<typeof WorkKey>) =>
						query(Assignments).where((r) => and(eq(r.session, session), eq(r.id, id))),
				},
			),
			prepare: ({ session, job }, ctx) =>
				self.tx(async (tx) => {
					const old = await tx.get(jobs, { session, id: job.id });
					if (old) {
						if (old.owner !== job.owner || old.job.question !== job.question) throw stale();
						return old.job;
					}
					insert(tx, session, job);
					return job;
				}, ctx),
			withdraw: ({ session, range }, ctx) =>
				self.tx((tx) => {
					tx.deleteWhere(cards, (r) =>
						and(eq(r.session, session), gte(r.entry, range.from), lte(r.entry, range.through)),
					);
					tx.deleteWhere(jobs, (r) =>
						and(eq(r.session, session), gte(r.entry, range.from), lte(r.entry, range.through)),
					);
					return null;
				}, ctx),
			change: ({ session, id, change }: Static<typeof Changes>, ctx: Context) =>
				self.tx(async (tx) => {
					const old = await tx.get(jobs, { session, id });
					if (!old) return null;
					const current = old.job;
					if (!individual(current.mode) && !inRoom(current, (await tx.get(rooms, { session }))?.room.bots ?? [])) {
						if ("action" in change) return null;
						change = { ...change, event: { kind: "discard" } };
					}
					const next = "action" in change ? control(current, change) : advance(current, change);
					if (!next) return null;
					const deliver =
						!individual(next.mode) && (next.state === "done" || next.state === "partial") && !!next.summary;
					const post = deliver ? await tx.get(lines, { session, id }) : undefined;
					const prior =
						deliver || ("action" in change && change.action === "retry")
							? await tx.get(lines, { session, id: next.answer })
							: undefined;
					if (prior?.data.kind === "reply" && prior.data.state === "added") return null;
					if (deliver) {
						if (post?.lane !== shared || post.data.kind !== "post" || post.owner !== next.owner) throw stale();
						const base = { id: next.answer, author: post.data.author, bot: MAIN, source: id, text: next.summary };
						if (next.mode === "suggestion") {
							if (prior) return null;
							put(tx, session, shared, {
								...base,
								kind: "offer",
								state: "ready",
								approach: "organize",
								mentions: next.targets,
							});
						} else put(tx, session, shared, { ...base, kind: "reply", state: "done", mentions: [] });
					}
					// 共享建议与任务回执同一事务提交。保留原发言的逐项负责人，生成文本无权增加点名。
					if (
						next.mode === "discovery" &&
						next.reminder &&
						next.summary &&
						!("action" in change) &&
						change.event.kind === "finish"
					) {
						const entry = next.entry;
						if (!(await tx.get(cards, { session, entry }))) {
							const text = `${next.reminder}\n\n${next.summary.replace(/(^|[^\w.+-])[@＠](?=\S)/gu, "$1")}`;
							tx.put(cards, {
								session,
								entry,
								owner: next.owner,
								card: {
									entry,
									ticket: next.answer,
									source: next.question,
									author: next.owner,
									bot: MAIN,
									state: "ready",
									text,
									mentions: next.targets,
								},
							});
						}
					}
					tx.update(jobs, { session, id }, { job: next });
					if ("action" in change && change.action === "retry")
						tx.start(delivery, { session, work: { id, attempt: next.attempt } });
					return next;
				}, ctx),
			passes: self.queries(
				links,
				{ reads: ["ticket"], map: (r) => ({ ticket: r.ticket }) },
				{
					mine: ({ person }: Static<typeof LinksOf>) =>
						query(Links)
							.where((r) => eq(r.person, person))
							.orderBy((r) => r.ticket, "desc"),
				},
			),
			targets: self.queries(
				links,
				{ reads: ["session"], map: (r) => ({ session: r.session }) },
				{
					one: ({ person, ticket }: Static<typeof Link>) =>
						query(Links).where((r) => and(eq(r.person, person), eq(r.ticket, ticket))),
				},
			),
			rooms: self.queries(
				rooms,
				{ reads: ["room"], map: (r) => r.room },
				{ one: ({ session }: { session: SessionId }) => query(Rooms).where((r) => eq(r.session, session)) },
			),
			lines: self.queries(
				lines,
				{ reads: ["data"], map: (r) => r.data },
				{
					in: history,
					// by_source 精确匹配群和原发言。
					replies: ({ session, id }: Static<typeof WorkKey>) =>
						query(Lines)
							.where((r) => eq(r.sourceKey, sourceKey(session, id)))
							.orderBy((r) => r.id, "asc"),
					one: ({ session, id }: Static<typeof WorkKey>) =>
						query(Lines).where((r) => and(eq(r.session, session), eq(r.id, id))),
				},
			),
			stopReply: ({ session, id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id });
					if (
						row?.lane === shared &&
						row.data.kind === "reply" &&
						(row.data.state === "waiting" || row.data.state === "running")
					)
						tx.update(lines, { session, id }, { data: { ...row.data, state: "stopped" } });
					return null;
				}, ctx),
			create: async ({ session, room, author, excerpt }: Static<typeof Create>, ctx: Context) => {
				await self.tx(async (tx) => {
					if (await tx.get(rooms, { session })) throw stale();
					tx.put(rooms, { session, room });
					for (const person of room.people) tx.put(links, { person, session, ticket: uuidv7() });
					if (excerpt)
						put(tx, session, shared, { id: uuidv7(), kind: "excerpt", author, text: excerpt, mentions: [] });
				}, ctx);
				await retained(author.person, session);
				return null;
			},
			recall: ({ session, person, recall: { source: id } }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id });
					if (!row || row.owner !== person || row.data.kind !== "post") throw stale();
					if (row.lane === "recalled") return null;
					if (row.lane !== shared) throw stale();
					// 保留原请求号防止重放复活。私聊与已采纳的文稿是独立副本。
					tx.update(
						lines,
						{ session, id },
						{ lane: "recalled", data: { kind: "post", author: row.data.author, id, text: "", mentions: [] } },
					);
					tx.deleteWhere(lines, (r) => eq(r.sourceKey, sourceKey(session, id)));
					tx.delete(jobs, { session, id });
					return null;
				}, ctx),
			readOnly: self.queries(
				readOnly,
				{ reads: ["person"], map: ({ person }) => ({ person }) },
				{
					in: ({ session }: { session: SessionId }) => query(ReadOnly).where((r) => eq(r.session, session)),
					one: ({ session, person }: { session: SessionId; person: PersonId }) =>
						query(ReadOnly).where((r) => and(eq(r.session, session), eq(r.person, person))),
				},
			),
			paperAccess: ({ session, access: { person, write } }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rooms, { session });
					if (row && (row.room.people.length < 2 || !row.room.people.includes(person))) throw stale();
					if (write) tx.delete(readOnly, { session, person });
					else tx.put(readOnly, { session, person });
					return null;
				}, ctx),
			saveBot: ({ session, member }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rooms, { session });
					if (!row || row.room.people.length < 2) throw stale();
					const bots = [...row.room.bots];
					const previous = member.kind === "edit" ? member.previous : undefined;
					const index = previous ? bots.findIndex((b) => b.bot === previous.bot) : bots.length;
					if (previous ? previous.bot === MAIN || !sameBot(previous, bots[index]) : bots.length >= BOT_LIMIT)
						throw stale();
					const next =
						member.kind === "main"
							? visibleBot(mainBot)
							: {
									...member.profile,
									name: member.profile.name.trim(),
									role: member.profile.role.trim(),
									bot: previous?.bot ?? (uuidv7() as BotId),
								};
					const key = folded(next.name);
					if (!key) throw invalid("args", "hooty: missing name", { message: messages.message("botEmpty") });
					if (
						(member.kind !== "main" && key === folded(mainBot.profile.name)) ||
						bots.some((b, i) => i !== index && folded(b.name) === key)
					)
						throw invalid("args", "hooty: duplicate name", { message: messages.message("botDuplicate") });
					bots[index] = next;
					tx.update(rooms, { session }, { room: { ...row.room, bots } });
					return null;
				}, ctx),
			removeBot: ({ session, remove: { bot } }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rooms, { session });
					if (!row || row.room.people.length < 2) throw stale();
					const bots = row.room.bots.filter((b) => b.bot !== bot);
					if (bots.length !== row.room.bots.length) tx.update(rooms, { session }, { room: { ...row.room, bots } });
					return null;
				}, ctx),
			send: async ({ session, author, info, send, explicit }: Static<typeof Write>, ctx: Context) => {
				const lane = send.privately ? privateLane(author.person) : shared;
				const plan = planTurn(info, author, send.text, send.privately, send.bot, explicit);
				if (
					!plan.text ||
					(plan.bot && !plan.replies.length) ||
					(send.privately && (!info.team || !plan.replies.length)) ||
					(!send.privately && send.quote)
				)
					throw stale();
				await self.tx(async (tx) => {
					const old = await repeated(tx, session, author.person, send.request);
					if (old) {
						if (
							old.lane !== lane ||
							old.data.kind !== "post" ||
							old.data.text !== plan.text ||
							old.data.target !== plan.bot ||
							old.data.quoteId !== send.quote
						)
							throw stale();
						return null;
					}
					// 授权与写入之间可能刚移除了 Bot。此轮不自动换给别的 Bot。
					const current = await tx.get(rooms, { session });
					if (
						!current ||
						current.room.bots.length !== info.bots.length ||
						current.room.bots.some((b, i) => !sameBot(b, info.bots[i]))
					)
						throw stale();
					const cited = send.quote ? await tx.get(lines, { session, id: send.quote }) : undefined;
					if (send.quote && (cited?.lane !== shared || !cited.data.text)) throw stale();
					// 按 by_lane 仅查看原群最近的公开条目。不能使用私聊、引用或点名 Bot 的请求来处理建议。
					const subject =
						!send.privately && !plan.bot && info.bots.some((b) => b.bot === MAIN)
							? resolvedSubject(plan.text)
							: undefined;
					const reminders =
						subject || plan.offer
							? (await tx.page(lines, history({ session, lane: shared }), 32)).items.flatMap(({ data }) =>
									data.kind === "offer" ? [data] : [],
								)
							: [];
					if (subject) {
						const matches = reminders.filter((r) => completedBy(r, author.person, subject));
						const item = matches[0];
						if (matches.length === 1 && item)
							tx.update(lines, { session, id: item.id }, { data: { ...item, state: "dismissed" } });
					}
					const source = explicit ? send.request : uuidv7();
					put(
						tx,
						session,
						lane,
						{
							kind: "post",
							id: source,
							text: plan.text,
							author,
							mentions: plan.mentions,
							...(explicit ? { structured: true } : {}),
							...(plan.bot ? { target: plan.bot } : {}),
							...(cited ? { quote: cited.data.text, quoteId: cited.id } : {}),
						},
						send.request,
					);
					// 只有当前群内的公开发言可启动协作。主动建议等到有真实产物再写入。
					const proposed = plan.offer;
					const offer =
						proposed && reminders.some((r) => r.author.person === author.person && repeatedReminder(r, proposed))
							? undefined
							: proposed;
					const mode = plan.bot === MAIN ? "reply" : offer ? "suggestion" : undefined;
					if (!send.privately && mode && (explicit || mentioned(info, plan.text))) {
						const steps = planWork(plan.text, info.bots, mode);
						if (steps.length) {
							const targets = offer?.mentions ?? plan.mentions;
							const recipients = targets.map((id) => info.people.find((p) => p.person === id)!.name);
							insert(
								tx,
								session,
								newWork(
									{
										id: source,
										owner: author.person,
										entry: 0,
										mode,
										question: plan.text,
										...(offer && targets.length > 1 ? { reminder: offer.text } : {}),
										answer: uuidv7(),
										targets,
										recipients,
									},
									steps,
								),
							);
							tx.start(delivery, { session, work: { id: source, attempt: 1 } });
							return null;
						}
					}
					if (offer) put(tx, session, lane, { kind: "offer", source, id: uuidv7(), author, ...offer });
					const jobs = plan.replies.map((bot) => {
						const id = uuidv7();
						put(tx, session, lane, {
							kind: "reply",
							id,
							source,
							bot: bot.bot,
							author,
							mentions: [],
							text: "",
							state: "waiting",
						});
						return id;
					});
					if (jobs.length) tx.start(delivery, { session, work: { jobs } });
					return null;
				}, ctx);
				await retained(author.person, session);
				return null;
			},
			publish: ({ session, author, info, publish }: Static<typeof Return>, ctx: Context) =>
				self.tx(async (tx) => {
					const { source: id, audience, text } = publish;
					const row = await tx.get(lines, { session, id });
					const mentions = mentioned(info, text);
					if (
						!text.trim() ||
						!info.team ||
						!mentions ||
						row?.lane !== privateLane(author.person) ||
						row.data.kind !== "post" ||
						row.data.returned ||
						audience.length !== info.people.length ||
						audience.some((p, i) => p.person !== info.people[i]?.person || p.name !== info.people[i]?.name)
					)
						throw stale();
					tx.update(lines, { session, id }, { data: { ...row.data, returned: true } });
					put(tx, session, shared, {
						id: uuidv7(),
						kind: "return",
						author,
						text: text.trim(),
						mentions: mentions.map((p) => p.person),
					});
					return null;
				}, ctx),
			note: ({ session, author, note }: Static<typeof Append>, ctx: Context) =>
				self.tx(async (tx) => {
					if (await tx.get(readOnly, { session, person: author.person })) throw stale();
					const old = await repeated(tx, session, author.person, note.request);
					if (!note.text.trim() || (old && (old.lane !== paper || old.data.text !== note.text))) throw stale();
					if (!old) append(tx, session, author, note.text, note.request);
					return null;
				}, ctx),
			decide: ({ session, author, info, decide: { source: id, action } }: Static<typeof Act>, ctx: Context) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id });
					if (
						row?.lane !== shared ||
						(action === "adopt" && (await tx.get(readOnly, { session, person: author.person })))
					)
						throw stale();
					const data = row.data;
					if (data.kind !== "offer" && data.kind !== "reply") throw stale();
					const bots = (await tx.get(rooms, { session }))?.room.bots ?? [];
					if (!bots.some((b) => b.bot === data.bot)) throw stale();
					const work = await tx.get(jobs, { session, id: data.source });
					if (work && (!inRoom(work.job, bots) || (work.job.state !== "done" && work.job.state !== "partial")))
						throw stale();
					if (data.kind === "offer" && (data.state === "ask" || data.state === "ready")) {
						if (!sameAudience(info, data)) throw stale();
						if ((action === "list" && data.state !== "ask") || (action === "adopt" && data.state !== "ready"))
							throw stale();
						tx.update(
							lines,
							{ session, id },
							{
								data: {
									...data,
									state: action === "list" ? "ready" : action === "adopt" ? "added" : "dismissed",
								},
							},
						);
						if (action === "adopt") append(tx, session, author, data.text.replace(/(^|\s)@(?=\S)/gu, "$1"));
					} else if (data.kind === "reply" && data.state === "done" && action === "adopt") {
						const source = await tx.get(lines, { session, id: data.source });
						if (source?.lane !== shared || source.data.kind !== "post" || !sameAudience(info, source.data))
							throw stale();
						tx.update(lines, { session, id }, { data: { ...data, state: "added" } });
						append(tx, session, author, data.text);
					} else throw stale();
					return null;
				}, ctx),
			origin: ({ session, job }: Static<typeof Job>, ctx: Context) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id: job });
					if (row?.data.kind !== "reply") return null;
					const reply = row.data;
					const source = await tx.get(lines, { session, id: reply.source });
					if (source?.data.kind !== "post" || source.lane !== row.lane || source.owner !== row.owner) return null;
					if (
						source.owner !== source.data.author.person ||
						(row.lane !== shared && row.lane !== privateLane(source.owner))
					)
						return null;
					return { person: source.owner, bot: reply.bot, privately: row.lane !== shared };
				}, ctx),
			claim: ({ session, job: id }: Static<typeof Job>, ctx: Context) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id });
					if (!row || row.data.kind !== "reply" || row.data.state !== "waiting") return null;
					const reply = row.data;
					const source = await tx.get(lines, { session, id: reply.source });
					const bot = (await tx.get(rooms, { session }))?.room.bots.find((b) => b.bot === reply.bot);
					if (!bot || !source || source.lane !== row.lane || source.data.kind !== "post") return null;
					const post = source.data;
					const earlier = query(Lines)
						.where((r) => and(eq(r.session, session), eq(r.lane, row.lane), lt(r.id, reply.source)))
						.orderBy((r) => r.id, "desc");
					const prior = await tx.page(lines, earlier, 10);
					const notes = await tx.page(lines, history({ session, lane: paper }), 4);
					const background = [...notes.items.reverse(), ...prior.items.reverse()].flatMap(({ data }) =>
						data.text && data.kind !== "offer" ? [data.text.slice(0, 2000)] : [],
					);
					tx.update(lines, { session, id }, { data: { ...reply, state: "running" } });
					return { bot, question: post.text, background, ...(post.quote ? { quote: post.quote } : {}) };
				}, ctx),
			finish: ({ session, job: id, text }: Static<typeof Completion>, ctx: Context) =>
				self.tx(async (tx) => {
					const row = await tx.get(lines, { session, id });
					if (
						row?.data.kind === "reply" &&
						(row.data.state === "running" || (row.data.state === "waiting" && !text))
					) {
						const reply = row.data;
						if (text && !(await tx.get(rooms, { session }))?.room.bots.some((b) => b.bot === reply.bot))
							text = null;
						tx.update(
							lines,
							{ session, id },
							{ data: { ...row.data, state: text ? "done" : "failed", text: text ?? "" } },
						);
					}
					return null;
				}, ctx),
		};
	});
}
