// 本机命令是传输通道。验证设备登录后，每个用户对象都用本次验证出的真人身份打开。
import {
	type Ctx,
	callerKeyOf,
	contribute,
	type FacetHost,
	isChordError,
	type JsonValue,
	type PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	sessionOf,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { hashToken, ServerCommands, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { personalInstance, requirePersonal } from "./bot-instance.ts";
import { BotStore } from "./bot-store.ts";
import { type BotId, catalog, MAIN, SessionBot, visibleBot } from "./bots.ts";
import { type Command, Failure, fail, parseCommand, parseProfile } from "./cli.ts";
import { CliStore, type Receipt, rows, serveCliStore } from "./cli-store.ts";
import { task, tasks } from "./cli-tasks.ts";
import { CliTurn } from "./cli-turn.ts";
import { hooty } from "./plugin.ts";
import { Discussion, RoomSummary } from "./room.ts";
import { RoomStore } from "./room-store.ts";
import { sharedBots } from "./shared-work.ts";

type Scope = Ctx<PiRoamPrincipal>;
export type Caller = { server: Scope; ctx: Scope; person: PersonId; name: string };
type Write = Extract<Command, { requestId: string }>;

async function info({ ctx }: Caller, session: SessionId) {
	const room = await ctx.get(Discussion, { session });
	return until(room.info, () => true, ctx);
}
async function personal({ server, ctx, person }: Caller) {
	if (!(await personalInstance(server, person))) return [];
	const store = await server.get(BotStore, {});
	const all = [];
	for await (const profile of rows(store.profiles.mine, { person }, ctx)) all.push(profile);
	return catalog(all).map(visibleBot);
}
async function profileOf({ server, ctx, person }: Caller, bot: BotId) {
	try {
		return (await (await server.get(BotStore, {})).profile({ person, bot }, ctx)).profile;
	} catch (e) {
		if (isChordError(e, "invalid")) fail("invalid_bot");
		throw e;
	}
}
async function read(c: Caller, r: Exclude<Command, Write>): Promise<JsonValue> {
	const { ctx, server, person } = c;
	switch (r.op) {
		case "bot list": {
			const rows = r.room ? (await info(c, r.room as SessionId)).bots : await personal(c);
			return { bots: rows.map(({ bot, name, role }) => ({ botId: bot, name, role, isMain: bot === MAIN })) };
		}
		case "room list": {
			if (r.room) {
				const group = await info(c, r.room as SessionId);
				return {
					roomId: r.room,
					name: group.title,
					members: group.people.map(({ person, name }) => ({ memberId: person, name, isMe: person === group.me })),
				};
			}
			const rooms: JsonValue[] = [];
			const index = await server.get(RoomStore, {});
			for await (const { ticket } of rows(index.passes.mine, { person }, ctx)) {
				const ref = await ctx.get(RoomSummary, { ticket });
				const item = await until(ref.item, () => true, ctx);
				if (item) rooms.push({ roomId: item.session, name: item.title });
			}
			return { rooms };
		}
		case "task status":
			return task(c, r.task, false);
		case "task list":
			return tasks(c, r);
		default:
			return fail("invalid_argument");
	}
}
async function write(c: Caller, r: Write): Promise<JsonValue> {
	const { server, ctx, person, name } = c;
	if (r.op === "bot create" || "new" in r) await requirePersonal(server, person);
	const receipts = await server.get(CliStore, {});
	const request = r.requestId;
	const bot = (r.op === "bot run" ? (r.bot ?? MAIN) : "") as BotId;
	const hash = hashToken(JSON.stringify(r, Object.keys(r).sort()));
	let row = await receipts.begin(
		{ person, request, hash, op: r.op, session: "room" in r ? r.room : "session" in r ? r.session : "", bot },
		ctx,
	);
	if (row.hash !== hash) fail("request_conflict");
	if (row.phase === "removed" || row.status === "withdrawn") fail("forbidden");
	const { ticket } = row;
	const advance = async (phase: Receipt["phase"], session = row.session) => {
		row = await receipts.advance({ person, request, phase, session }, ctx);
	};
	const accepted = async (result: JsonValue) => {
		if (row.phase !== "accepted") await advance("accepted");
		return result;
	};
	if (r.op === "task stop") {
		return accepted(await task(c, r.task, row.phase === "accepted" ? "check" : "apply"));
	}
	if (r.op === "bot create") {
		const profile = parseProfile(r.text);
		if (row.phase !== "accepted") {
			try {
				await (await server.get(BotStore, {})).save(
					{ person, edit: { profile, revision: 0 }, creation: ticket as BotId },
					ctx,
				);
			} catch (e) {
				if (isChordError(e, "invalid")) fail("duplicate_bot");
				throw e;
			}
		}
		return accepted({ botId: ticket, name: profile.name.trim() });
	}
	if ("room" in r) {
		const session = r.room as SessionId;
		const group = await info(c, session);
		const author = group.people.find((p) => p.person === person);
		if (!author || !group.send) fail("forbidden");
		const ids = (r.mention ?? []) as PersonId[];
		if (ids.some((id) => !group.people.some((p) => p.person === id))) fail("invalid_member");
		if (bot && !group.bots.some((b) => b.bot === bot)) fail("invalid_bot");
		if (row.phase !== "accepted") {
			await (await server.get(RoomStore, {})).send(
				{
					session,
					author,
					info: group,
					explicit: ids,
					send: { request: ticket, text: r.text, privately: false, ...(bot ? { bot } : {}) },
				},
				ctx,
			);
		}
		return accepted(
			bot
				? { taskId: ticket, roomId: session, state: "queued", mentions: ids }
				: { roomId: session, messageId: ticket, mentions: ids },
		);
	}
	if ("new" in r) {
		const root = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "make");
		if (!root) fail("forbidden");
		if (row.phase === "creating") fail("outcome_unknown");
		if (!row.session) {
			const profile = await profileOf(c, bot);
			// 新建会话接口没有幂等键。在宿主返回前中断时保留占位，不能再次创建。
			await advance("creating");
			const created = await root.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name: profile.name,
					input: { shared: false, nameFromFirstMessage: true, ...(profile.model ? { model: profile.model } : {}) },
				},
				ctx,
			);
			await advance("pending", sessionOf(created.workspace));
		}
	}
	const session = row.session as SessionId;
	const access = await server.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const sessionBot = await ctx.get(SessionBot, { session });
	if ((await until(sessionBot.discussion, () => true, ctx)) !== "none") fail("forbidden");
	const shared = await until(sessionBot.shared, () => true, ctx);
	if (shared && !sharedBots.some((b) => b.bot === bot)) fail("invalid_bot");
	if (!shared && bot !== MAIN && !("new" in r)) {
		await requirePersonal(server, person);
		await profileOf(c, bot);
	}
	if (
		!access.answer.value?.ticks.includes("send") ||
		(!shared && bot !== MAIN && !access.answer.value.ticks.includes("configure"))
	)
		fail("forbidden");
	if (row.phase !== "accepted") {
		const worker = await server.get(CliTurn, { session });
		await worker.submit({ ticket, person, name, text: r.text }, ctx);
	}
	return accepted({ taskId: ticket, sessionId: session, state: "queued" });
}

export function serveCli(host: FacetHost<PiRoamPrincipal>) {
	serveCliStore(host);
	contribute(host, hooty.id("cli"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const auth = self.get(SignIns, {});
		// 同一请求的后续调用等待第一次交接，再独立验权和读取回执。
		const pending = new Map<string, Promise<void>>();
		self.contribute(ServerCommands, {
			name: "hooty-bot",
			run: async (context, args) => {
				let requestId: string | undefined;
				let release: (() => void) | undefined;
				try {
					const { token, request: r } = parseCommand(args);
					if ("requestId" in r) requestId = r.requestId;
					const signed = await auth.verify(token, context);
					if (signed?.kind !== "person" || !signed.signIn) fail("unauthenticated");
					const { person, name, signIn } = signed;
					if (r.op === "bot logout") {
						await auth.revoke({ person, signIn }, context);
						return { ok: true };
					}
					if (requestId) {
						const key = JSON.stringify([person, requestId]);
						const previous = pending.get(key);
						const gate = Promise.withResolvers<void>();
						pending.set(key, gate.promise);
						release = () => {
							if (pending.get(key) === gate.promise) pending.delete(key);
							gate.resolve();
						};
						if (previous) {
							await previous;
							if (!(await auth.verify(token, context))) fail("unauthenticated");
						}
					}
					const root = runtime.value.host;
					const result = await root.root(
						(server) =>
							root.root(
								async (ctx) => {
									const caller = { ctx, server, person, name };
									return "requestId" in r ? write(caller, r) : read(caller, r);
								},
								context,
								{ principal: signed },
							),
						context,
					);
					return { ok: true, ...(requestId ? { requestId } : {}), ...(result as Record<string, JsonValue>) };
				} catch (e) {
					const failure =
						e instanceof Failure
							? e
							: isChordError(e, "forbidden")
								? new Failure("forbidden")
								: isChordError(e, "invalid")
									? new Failure("invalid_argument")
									: new Failure("unavailable");
					if (failure.code === "unavailable")
						reportError(
							"hooty: command failed",
							isChordError(e) ? e.code : e instanceof Error ? e.name : "Error",
							context,
						);
					return {
						ok: false,
						...(requestId ? { requestId } : {}),
						error: { code: failure.code, message: failure.message },
					};
				} finally {
					release?.();
				}
			},
		});
	});
}
