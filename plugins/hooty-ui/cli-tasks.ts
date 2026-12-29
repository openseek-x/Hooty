// 任务号仅定位发言。先验当前读权、群成员和停止权，再取进度。列表永远不带正文。
import { callerKeyOf, isChordError, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionBot } from "./bots.ts";
import { Failure, fail } from "./cli.ts";
import type { Caller } from "./cli-server.ts";
import { CliStore, type Receipt, rows } from "./cli-store.ts";
import { CliTurn, type Turn } from "./cli-turn.ts";
import { active, type Progress, WorkItem } from "./dispatch.ts";
import { RoomStore } from "./room-store.ts";

type Stop = false | "check" | "apply";
function state(progress: Progress) {
	return progress.state === "done" ? "succeeded" : progress.state;
}
function where(session: SessionId, room: boolean): Record<string, string> {
	return { [room ? "roomId" : "sessionId"]: session };
}
function native(session: SessionId, id: string) {
	return `${session}:${id}`;
}
async function target({ server, ctx, person }: Caller, session: SessionId, stop: Stop) {
	const rights = await server.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const check = () => {
		const ticks = rights.answer.value?.ticks;
		if (!ticks?.includes("read") || (stop && !ticks.includes("stop"))) fail("forbidden");
	};
	check();
	const bot = await ctx.get(SessionBot, { session });
	const group = await until(bot.discussion, () => true, ctx);
	if (group === "outside") fail("forbidden");
	return { room: group === "joined", check, bot };
}

async function inspect(c: Caller, session: SessionId, taskId: string, stop: Stop, row?: Receipt, listing = false) {
	if (row?.status === "withdrawn") fail("forbidden");
	const { ctx, server } = c;
	const { room, check, bot } = await target(c, session, stop);
	const location = where(session, room);
	const base = { taskId, ...location, source: row ? "cli" : "chat" };
	const store = await server.get(RoomStore, {});
	const key = row ? { ticket: row.ticket } : undefined;
	const worker = key && !room && !listing ? await server.get(CliTurn, { session }) : undefined;
	check();
	let turn: Turn | null | undefined;
	if (listing && row && !room) {
		if (!row.status) fail("forbidden");
		turn = { state: row.status, entry: row.entry };
	} else if (worker && key) turn = await worker.inspect({ ...key, stop: false }, ctx);
	if (turn === null) fail("forbidden");
	let id = row?.ticket ?? taskId.slice(taskId.lastIndexOf(":") + 1);
	if (turn) id = turn.entry ? ((await until(bot.shared, () => true, ctx)) ? "s" : "p") + turn.entry : "";
	const item = id ? await ctx.get(WorkItem, { session, id }) : undefined;
	let current = item ? await until(item.view, () => true, ctx) : null;
	if (current && item) {
		if (stop === "apply" && active(current.progress)) {
			if (!current.stop) fail("forbidden");
			await item.act({ id, attempt: current.progress.attempt, action: "stop" }, ctx);
			current = await until(item.view, (v) => !v || !active(v.progress), ctx);
			if (!current) fail("forbidden");
		}
		const p = current.progress;
		const running = turn && ["queued", "running", "waiting_approval", "stopping"].includes(turn.state);
		if (stop === "apply" && running && worker && key) {
			check();
			await worker.inspect({ ...key, stop: true }, ctx);
		}
		check();
		return {
			...base,
			work: native(session, id),
			state: p.state === "done" && turn ? (stop === "apply" && running ? "stopping" : turn.state) : state(p),
			steps: p.steps.map((s) => ({
				botId: s.bot.bot,
				name: s.bot.name,
				state: s.state === "done" ? "succeeded" : s.state,
				result: s.output,
			})),
			result: p.attempt > 1 ? p.summary : (turn?.result ?? p.summary),
			reason: turn?.reason ?? (p.state === "failed" ? "dispatch_failed" : ""),
		};
	}
	if (!row) fail("forbidden");
	if (room) {
		const source = (await store.lines.one.page({ session, id }, 1, ctx)).items[0];
		if (source?.kind !== "post" || !source.structured || source.target !== row.bot) fail("forbidden");
		const replies = () => store.lines.replies.page({ session, id }, 1, ctx);
		let reply = (await replies()).items[0];
		if (stop === "apply" && reply?.kind === "reply") {
			check();
			await store.stopReply({ session, id: reply.id }, ctx);
			reply = (await replies()).items[0];
		}
		if (reply?.kind !== "reply") fail("forbidden");
		check();
		return {
			...base,
			botId: row.bot,
			state:
				reply.state === "waiting"
					? "queued"
					: reply.state === "added" || reply.state === "done"
						? "succeeded"
						: reply.state,
			result: reply.text,
			reason: reply.state === "failed" ? "reply_failed" : "",
		};
	}
	if (listing && turn) return { ...base, state: turn.state };
	if (!worker || !turn || !key) fail("forbidden");
	check();
	const status = stop === "apply" ? await worker.inspect({ ...key, stop: true }, ctx) : turn;
	if (!status) fail("forbidden");
	check();
	return { ...base, botId: row.bot, state: status.state, reason: status.reason ?? "", result: status.result ?? "" };
}

export async function task(c: Caller, id: string, stop: Stop) {
	if (id.includes(":")) {
		const session = id.slice(0, id.lastIndexOf(":")) as SessionId;
		return inspect(c, session, id, stop);
	}
	const receipt = (await (await c.server.get(CliStore, {})).receipts.one.page({ ticket: id }, 1, c.ctx)).items[0];
	if (receipt?.op !== "bot run" || receipt.phase !== "accepted") fail("forbidden");
	return inspect(c, receipt.session as SessionId, id, stop, receipt);
}
export async function tasks(c: Caller, filter: { session?: string; room?: string }) {
	const { ctx, server } = c;
	const session = (filter.session ?? filter.room) as SessionId | undefined;
	if (session && (await target(c, session, false)).room !== !!filter.room) fail("forbidden");
	const ledger = (await server.get(CliStore, {})).receipts;
	const store = await server.get(RoomStore, {});
	const receipts = session ? rows(ledger.in, { session }, ctx) : rows(ledger.all, {}, ctx);
	const jobs = session ? rows(store.tasks.in, { session }, ctx) : rows(store.tasks.all, {}, ctx);
	const seen = new Set<string>();
	const tasks = [];
	async function show(session: SessionId, id: string, row?: Receipt) {
		try {
			const item = await inspect(c, session, id, false, row, true);
			if ("work" in item) seen.add(item.work);
			const steps = "steps" in item ? item.steps : [];
			return {
				taskId: id,
				source: item.source,
				...where(session, "roomId" in item),
				state: item.state,
				progress: { total: steps.length, completed: steps.filter((s) => s.state === "succeeded").length },
			};
		} catch (e) {
			// 任务目录包含其他人的编号，失去读权或仅限私人的记录不出现在结果中。
			if (isChordError(e, "forbidden") || (e instanceof Failure && e.code === "forbidden")) return;
			throw e;
		}
	}
	for await (const row of receipts) {
		if (row.phase !== "accepted") continue;
		const item = await show(row.session as SessionId, row.ticket, row);
		if (item) tasks.push(item);
	}
	for await (const job of jobs) {
		const id = native(job.session, job.id);
		if (seen.has(id)) continue;
		const item = await show(job.session, id);
		if (item) tasks.push(item);
	}
	return { tasks };
}
