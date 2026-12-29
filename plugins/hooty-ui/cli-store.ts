// 请求编号只属于当前实例的某个人。只保存摘要、内部编号和任务定位信息，正文留在原会话。
import {
	allow,
	and,
	arr,
	type Context,
	constant,
	deny,
	eq,
	evolveTable,
	type FacetHost,
	gt,
	gte,
	int,
	lte,
	method,
	type NamedQuery,
	ne,
	obj,
	oneOf,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	type Static,
	str,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { retention } from "./bot-store.ts";
import { Withdraw } from "./bot-work.ts";
import { BotId } from "./bots.ts";
import { CliReports, Snapshot, Status } from "./cli-turn.ts";
import { hooty } from "./plugin.ts";
import { RoomStore } from "./room-store.ts";

// 单次 SQL 最多取一页，继续读取同一查询的游标，避免目录在页尾静默截断。
export async function* rows<T, A>(source: NamedQuery<T, A>, args: A, ctx: Context) {
	let after: string | undefined;
	do {
		const page = await source.page(args, 64, ctx, after ? { after } : undefined);
		yield* page.items;
		after = page.next;
	} while (after);
}
const key = { person: PersonId, request: str() };
const fields = { ...key, hash: str(), op: str(), session: str(), bot: BotId };
const phase = oneOf("pending", "creating", "accepted", "removed");
const row = { ...fields, ticket: str(), phase };
const Receipt = obj({ ...row, entry: int(), status: Status });
export type Receipt = Static<typeof Receipt>;
export const ReceiptsV1 = hooty.table("cli-requests", {
	version: 1,
	columns: { ...row, phase: str() },
	key: ["person", "request"],
	indexes: { by_ticket: ["ticket"], by_session: ["session", "op", "ticket"], by_op: ["op", "ticket"] },
});
const Receipts = evolveTable(ReceiptsV1, (t) =>
	t
		.add("entry", int({ default: 0 }))
		.add("status", str({ default: "" }))
		.index("by_entry", ["session", "entry"]),
);
const Start = obj(fields);
const Advance = obj({ ...key, session: str(), phase });
const Person = obj({ person: PersonId });
const Target = obj({ session: SessionId });
const Batch = obj({ session: SessionId, items: arr(Snapshot, { max: 64 }) });
const Seek = obj({ session: SessionId, after: str() });
const Range = obj({ session: SessionId, range: Withdraw });
export const CliStore = hooty.local("cli-store", {
	version: 2,
	params: {},
	members: {
		save: method(Batch),
		pending: method(Seek, arr(str(), { max: 64 })),
		withdraw: method(Range),
		receipts: queries(Receipt, { one: obj({ ticket: str() }), in: Target, all: obj({}) }),
		begin: method(Start, Receipt),
		advance: method(Advance, Receipt),
		removed: method(Target),
		forget: method(Person),
	},
});
export function serveCliStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		CliReports,
		({ session }, _p, _a, self) => {
			const store = self.get(CliStore, {});
			const rooms = self.get(RoomStore, {}).rooms;
			return {
				save: ({ items }, ctx) => store.save({ session, items }, ctx),
				pending: async ({ after }, ctx) => {
					const page = await store.pending({ session, after }, ctx);
					// 群交办只存在群消息表里，不会产生普通会话的提交记录。
					if (!after && page.length && (await rooms.one.page({ session }, 1, ctx)).items.length) return [];
					return page;
				},
			};
		},
		{
			admit: ({ session }, p) =>
				constant(p.kind === "worker" && p.session === session ? allow({}) : deny("hooty: session worker required")),
		},
	);
	host.serve(CliStore, (_params, self) => {
		const table = self.table(Receipts);
		const forget = ({ person }: Static<typeof Person>, ctx: Context) =>
			self.tx(async (tx) => {
				tx.deleteWhere(table, (r) => eq(r.person, person));
				return null;
			}, ctx);
		const removed = ({ session }: Static<typeof Target>, ctx: Context) =>
			self.tx(async (tx) => {
				// 会话删除后保留去重凭证，旧的 --new 重放不能再造一个会话。
				tx.updateWhere(table, (r) => eq(r.session, session), {
					session: "",
					op: "",
					bot: "" as BotId,
					phase: "removed",
					status: "",
					entry: 0,
				});
				return null;
			}, ctx);
		const retained = retention(self, forget, removed);
		return {
			forget,
			removed,
			withdraw: ({ session, range }, ctx) =>
				self.tx(async (tx) => {
					tx.updateWhere(
						table,
						(r) => and(eq(r.session, session), gte(r.entry, range.from), lte(r.entry, range.through)),
						{ status: "withdrawn" },
					);
					return null;
				}, ctx),
			pending: ({ session, after }, ctx) =>
				self.tx(async (tx) => {
					const page = await tx.page(
						table,
						query(Receipts)
							.where((r) =>
								and(
									eq(r.session, session),
									eq(r.op, "bot run"),
									gt(r.ticket, after),
									ne(r.status, "withdrawn"),
									ne(r.status, "succeeded"),
									ne(r.status, "stopped"),
									ne(r.status, "failed"),
								),
							)
							.orderBy((r) => r.ticket, "asc"),
						64,
					);
					return page.items.map((r) => r.ticket);
				}, ctx),
			save: ({ session, items }, ctx) =>
				self.tx(async (tx) => {
					for (const { ticket, entry, status } of items) {
						tx.updateWhere(
							table,
							(r) =>
								and(
									eq(r.ticket, ticket),
									eq(r.session, session),
									eq(r.op, "bot run"),
									ne(r.status, "withdrawn"),
								),
							{ status, entry },
						);
					}
					return null;
				}, ctx),
			receipts: self.queries(
				table,
				{ map: (r) => ({ ...r, phase: r.phase as Receipt["phase"], status: r.status as Status }) },
				{
					// 按 by_ticket 定位回执。按会话和全部交办分别走 by_session、by_op。
					one: ({ ticket }: { ticket: string }) => query(Receipts).where((r) => eq(r.ticket, ticket)),
					in: ({ session }: Static<typeof Target>) =>
						query(Receipts)
							.where((r) => and(eq(r.session, session), eq(r.op, "bot run")))
							.orderBy((r) => r.ticket, "desc"),
					all: (_args: Record<never, never>) =>
						query(Receipts)
							.where((r) => eq(r.op, "bot run"))
							.orderBy((r) => r.ticket, "desc"),
				},
			),
			begin: async (input, ctx) => {
				const result = await self.tx(async (tx) => {
					const old = await tx.get(table, { person: input.person, request: input.request });
					if (old) return { ...old, phase: old.phase as Receipt["phase"], status: old.status as Status };
					const created: Receipt = { ...input, ticket: uuidv7(), phase: "pending", entry: 0, status: "" };
					tx.put(table, created);
					return created;
				}, ctx);
				await retained(input.person);
				return result;
			},
			advance: async ({ person, request, phase, session }, ctx) => {
				const next = await self.tx(async (tx) => {
					const before = await tx.get(table, { person, request });
					if (!before || before.phase === "removed") throw new Error("hooty: expired receipt");
					if (phase === "creating" && (before.phase !== "pending" || before.session))
						throw new Error("hooty: creation already started");
					// 受理和首次上报可能先后到达，不能用排队状态覆盖较新的进度。
					const status = before.status || (before.op === "bot run" && phase === "accepted" ? "queued" : "");
					const result = { ...before, session, phase, status: status as Status };
					tx.put(table, result);
					return result;
				}, ctx);
				await retained(person, session ? (session as SessionId) : undefined);
				return next;
			},
		};
	});
}
