// 建议与文稿共用事务。与对话配置分库存储，建议的存储故障不能卡住下一轮生成。
import {
	and,
	bool,
	type Context,
	createLanguage,
	eq,
	type FacetHost,
	gte,
	inArray,
	int,
	invalid,
	json,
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
	ThingId,
	type Tx,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { retention } from "./bot-store.ts";
import {
	Byline,
	draftOf,
	emptyPaper,
	heading,
	joinPaper,
	PAPER_LIMIT,
	Paper,
	Pending,
	Review,
	Suggestion,
	sameSubject,
	Ticket,
	Withdraw,
} from "./bot-work.ts";
import { BotId, MAIN } from "./bots.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

const source = { session: SessionId, entry: int() };
const owner = { person: PersonId, session: SessionId };
const lookup = { person: PersonId, ticket: Ticket };
const origin = { ...source, thing: ThingId };
const proposed = {
	...origin,
	person: PersonId,
	suggestion: union([Suggestion, nul()]),
	subject: opt(str()),
	byline: union([Byline, nul()]),
};
const Write = obj({ ...owner, paper: Paper });
const Match = obj(proposed);
const Act = obj({ ...source, ...lookup, target: BotId, review: Review });
const OmitRange = obj({ session: SessionId, range: Withdraw });
const BylineScope = obj({ session: SessionId, person: union([PersonId, nul()]) });
const Bylines = hooty.table("bot-bylines", {
	version: 1,
	columns: { ...source, person: PersonId, bot: BotId, name: str() },
	key: ["session", "entry"],
	indexes: { by_author: ["person"] },
});
const Papers = hooty.table("bot-papers", {
	version: 1,
	columns: { ...owner, revision: int(), text: str() },
	key: ["person", "session"],
	indexes: { by_session: ["session"] },
});
const Offers = hooty.table("bot-offers", {
	version: 1,
	columns: {
		...origin,
		...lookup,
		bot: BotId,
		pending: bool(),
		result: str<"open" | "adopt" | "dismiss" | "withdraw">(),
		suggestion: json(union([Suggestion, nul()]), { version: 1 }),
	},
	key: ["session", "entry"],
	indexes: { by_owner: ["person", "pending", "ticket"], by_ticket: ["person", "ticket"] },
});
export const WorkStore = hooty.local("bot-work-store", {
	version: 2,
	params: {},
	members: {
		forget: method(obj({ person: PersonId })),
		removed: method(obj({ session: SessionId })),
		bylines: queries(Byline, { mine: BylineScope }),
		papers: queries(Paper, { one: obj(owner) }),
		pending: queries(Pending, { mine: obj({ person: PersonId }) }),
		origins: queries(obj(origin), { one: obj(lookup) }),
		offers: queries(obj({ ticket: Ticket, suggestion: union([Suggestion, nul()]) }), { one: obj(source) }),
		savePaper: method(Write, Paper),
		offer: method(Match),
		review: method(Act),
		withdraw: method(OmitRange),
	},
});

export const unavailable = () =>
	invalid("args", "hooty: private work unavailable", { message: messages.message("workUnavailable") });
const conflict = () => invalid("args", "hooty: stale paper", { message: messages.message("paperStale") });

export function serveWorkStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(WorkStore, (_params, self) => {
		const bylines = self.table(Bylines);
		const papers = self.table(Papers);
		const offers = self.table(Offers);
		function put(tx: Tx, key: { person: PersonId; session: SessionId }, revision: number, text: string) {
			if (text.length > PAPER_LIMIT)
				throw invalid("args", "hooty: paper too long", { message: messages.message("paperFull") });
			const saved = { text, revision: revision + 1 };
			tx.put(papers, { ...key, ...saved });
			return saved;
		}
		const forget = ({ person }: { person: PersonId }, ctx: Context) =>
			self.tx((tx) => {
				tx.deleteWhere(bylines, (row) => eq(row.person, person));
				tx.deleteWhere(offers, (row) => eq(row.person, person));
				tx.deleteWhere(papers, (row) => eq(row.person, person));
				return null;
			}, ctx);
		const removed = ({ session }: { session: SessionId }, ctx: Context) =>
			self.tx((tx) => {
				tx.deleteWhere(bylines, (row) => eq(row.session, session));
				tx.deleteWhere(offers, (row) => eq(row.session, session));
				tx.deleteWhere(papers, (row) => eq(row.session, session));
				return null;
			}, ctx);
		const retained = retention(self, forget, removed);
		return {
			forget,
			removed,
			// 署名按本人和会话一次读取，撤权立即切断来源。主键按消息排序，by_author 用于人员清理。
			bylines: self.queries(
				bylines,
				{
					reads: ["entry", "bot", "name"],
					map: ({ entry, bot, name }) => ({ entry, bot, name }),
				},
				{
					mine: ({ person, session }: Static<typeof BylineScope>) =>
						query(Bylines)
							.where((r) => and(person ? eq(r.person, person) : inArray(r.person, []), eq(r.session, session)))
							.orderBy((r) => r.entry, "asc"),
				},
			),
			papers: self.queries(
				papers,
				{ reads: ["text", "revision"], map: ({ text, revision }) => ({ text, revision }) },
				{
					one: ({ person, session }: { person: PersonId; session: SessionId }) =>
						query(Papers).where((r) => and(eq(r.person, person), eq(r.session, session))),
				},
			),
			// 目录只拿本人的不透明票号和 Bot 编号。会话、摘录和预览另行验权。
			pending: self.queries(
				offers,
				{ reads: ["ticket", "bot"], map: ({ ticket, bot }) => ({ ticket, bot }) },
				{
					mine: ({ person }: { person: PersonId }) =>
						query(Offers)
							.where((r) => and(eq(r.person, person), eq(r.pending, true), eq(r.bot, MAIN)))
							.orderBy((r) => r.ticket, "desc")
							.orderBy((r) => r.session, "desc")
							.orderBy((r) => r.entry, "desc"),
				},
			),
			origins: self.queries(
				offers,
				{ reads: ["session", "entry", "thing"], map: ({ session, entry, thing }) => ({ session, entry, thing }) },
				{
					one: ({ person, ticket }: { person: PersonId; ticket: Ticket }) =>
						query(Offers).where((r) => and(eq(r.person, person), eq(r.ticket, ticket))),
				},
			),
			offers: self.queries(
				offers,
				{ reads: ["ticket", "suggestion"], map: ({ ticket, suggestion }) => ({ ticket, suggestion }) },
				{
					one: ({ session, entry }: { session: SessionId; entry: number }) =>
						query(Offers).where((r) => and(eq(r.session, session), eq(r.entry, entry))),
				},
			),
			savePaper: async ({ session, person, paper }: Static<typeof Write>, ctx: Context) => {
				const key = { person, session };
				const saved = await self.tx(async (tx) => {
					const old = (await tx.get(papers, key)) ?? emptyPaper;
					if (old.revision !== paper.revision) {
						if (old.text === paper.text) return { revision: old.revision, text: old.text };
						throw conflict();
					}
					return put(tx, key, old.revision, paper.text);
				}, ctx);
				await retained(person, session);
				return saved;
			},
			offer: async (input: Static<typeof Match>, ctx: Context) => {
				const { session, person, entry, suggestion, byline, thing, subject } = input;
				await self.tx(async (tx) => {
					// 同一会话的 Durable 条目不变。改名、重放或再次打开都不能重新认领。
					if (byline && !(await tx.get(bylines, { session, entry })))
						tx.put(bylines, { session, person, ...byline });
					if (!suggestion && !subject) return;
					// 按会话主键倒序只取最近的建议，不扫描消息。处理与新增在同一事务，跨账号不合并。
					const recent = query(Offers)
						.where((r) => eq(r.session, session))
						.orderBy((r) => r.entry, "desc");
					const rows = (await tx.page(offers, recent, 16)).items.filter(
						(row) => row.person === person && row.pending && row.bot === MAIN,
					);
					if (subject) {
						const matches = rows.filter(
							(row) =>
								row.entry < entry &&
								row.suggestion?.items.length === 1 &&
								sameSubject(row.suggestion.items[0]!, subject),
						);
						if (matches.length === 1)
							tx.update(
								offers,
								{ session, entry: matches[0]!.entry },
								{ pending: false, result: "dismiss", suggestion: null },
							);
						return;
					}
					if (!suggestion || (await tx.get(offers, { session, entry }))) return;
					if (
						rows.some(
							({ suggestion: old }) =>
								old?.approach === suggestion.approach &&
								old.items.length === suggestion.items.length &&
								old.items.every((item, i) => item === suggestion.items[i]),
						)
					)
						return;
					tx.put(offers, {
						session,
						person,
						entry,
						thing,
						suggestion,
						bot: suggestion.bot,
						ticket: uuidv7() as Ticket,
						pending: true,
						result: "open",
					});
				}, ctx);
				await retained(person, session);
				return null;
			},
			withdraw: ({ session, range }: Static<typeof OmitRange>, ctx: Context) =>
				self.tx((tx) => {
					tx.deleteWhere(bylines, (r) =>
						and(eq(r.session, session), gte(r.entry, range.from), lte(r.entry, range.through)),
					);
					tx.updateWhere(
						offers,
						(r) =>
							and(
								eq(r.session, session),
								gte(r.entry, range.from),
								lte(r.entry, range.through),
								eq(r.pending, true),
							),
						{ pending: false, result: "withdraw", suggestion: null },
					);
					return null;
				}, ctx),
			review: async (
				{ session, entry, person, ticket, target, review: { action, home, locale } }: Static<typeof Act>,
				ctx: Context,
			) => {
				const key = { session, entry };
				await self.tx(async (tx) => {
					const offer = await tx.get(offers, key);

					if (!offer || offer.person !== person || offer.ticket !== ticket || target !== offer.bot)
						throw unavailable();
					const item = offer.suggestion;
					if (!item) {
						if (offer.result === action) return;
						throw unavailable();
					}
					if (action === "list") {
						if (!item.ready) tx.update(offers, key, { suggestion: { ...item, ready: true } });
						return;
					}
					if (action === "adopt") {
						if (!item.ready) throw unavailable();
						const to = { person, session: home };
						const existing = (await tx.get(papers, to)) ?? emptyPaper;
						const t = messages.in(
							createLanguage(locale, { catalogs: new Map(), own: new Map(), locales: [] }, (report) => {
								throw new Error(`hooty: ${report.kind}`);
							}),
						);
						const body = `${t(heading[item.approach])}\n${draftOf(item)}`;
						put(tx, to, existing.revision, joinPaper(existing.text, body));
					}
					tx.update(offers, key, { pending: false, result: action, suggestion: null });
				}, ctx);
				await retained(person, home);
				return null;
			},
		};
	});
}
