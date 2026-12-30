// 工具执行与回传都回查原发言。用户权限和 Agent 权限各自来自资源服务，不按角色名猜权限。
import {
	allow,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	idOf,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	ThingPlace,
	until,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { People, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineKeep,
	machineAnswer,
	machineAvailable,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
	foldersNow,
	inFolders,
	missingInside,
	PlaceFoldersOf,
	placeReachNow,
	reachablePath,
} from "@earendil-works/pi-roam/v1/server/files";
import { McpAccounts } from "@earendil-works/pi-roam/v1/server/mcp";
import { BotAccess, type Decision, type Operation, type Origin } from "./bot-access.ts";
import { personalInstance } from "./bot-instance.ts";
import { BotStore } from "./bot-store.ts";
import { writable } from "./bot-work-server.ts";
import { MAIN } from "./bots.ts";
import { CliStore } from "./cli-store.ts";
import { individual, inRoom } from "./dispatch.ts";
import { Reads } from "./room-server.ts";
import { RoomStore } from "./room-store.ts";
import { sharedPeople } from "./shared-server.ts";
import { sharedBots } from "./shared-work.ts";

type Scope = Ctx<PiRoamPrincipal>;
type Audience = { person: PersonId; others: PersonId[]; publicRoom?: boolean };
const refused = (reason: Decision["reason"]): Decision => ({ allowed: false, reason });
const granted: Decision = { allowed: true };

async function source(ctx: Scope, session: SessionId, origin: Origin): Promise<Audience | undefined> {
	const rooms = await ctx.get(RoomStore, {});
	const room = (await rooms.rooms.one.page({ session }, 1, ctx)).items[0];
	async function audience(person: PersonId, privately: boolean) {
		if (
			!room?.people.includes(person) ||
			!(await until((await ctx.get(Reads, { session, person })).send, () => true, ctx))
		)
			return;
		const readers = privately
			? []
			: await Promise.all(
					room.people
						.filter((id) => id !== person)
						.map(async (id) =>
							(await until((await ctx.get(Reads, { session, person: id })).read, () => true, ctx))
								? id
								: undefined,
						),
				);
		return { person, others: readers.filter((id) => id !== undefined), publicRoom: !privately };
	}
	async function shared(person: PersonId) {
		const people = await sharedPeople(ctx, session, person);
		if (people) return { person, others: people.map((p) => p.person).filter((id) => id !== person) };
	}
	if (origin.kind === "room") {
		const original = await rooms.origin({ session, job: origin.job }, ctx);
		if (!original || !room?.bots.some((b) => b.bot === original.bot)) return;
		const reply = (await rooms.lines.one.page({ session, id: origin.job }, 1, ctx)).items[0];
		if (reply?.kind !== "reply" || reply.state !== "running") return;
		return audience(original.person, original.privately);
	}
	if (origin.kind === "dispatch") {
		const job = (await rooms.assignments.one.page({ session, id: origin.job }, 1, ctx)).items[0];
		if (
			!job ||
			job.attempt !== origin.attempt ||
			job.state !== "running" ||
			(origin.step === -1
				? job.mode !== "reply" || job.attempt !== 1 || job.steps.some((s) => s.state !== "waiting")
				: job.steps[origin.step]?.state !== "running")
		)
			return;
		if (individual(job.mode)) {
			if (job.id.startsWith("s")) return shared(job.owner);
			if (!room && (await writable(ctx, session, job.owner))) return { person: job.owner, others: [] };
			return;
		}
		const post = (await rooms.lines.one.page({ session, id: job.id }, 1, ctx)).items[0];
		if (post?.kind !== "post" || post.author.person !== job.owner || !room || !inRoom(job, room.bots)) return;
		return audience(job.owner, false);
	}
	if (room) return;
	const { person, bot, ticket } = origin;
	if (ticket) {
		const receipt = (await (await ctx.get(CliStore, {})).receipts.one.page({ ticket }, 1, ctx)).items[0];
		if (
			!receipt ||
			receipt.op !== "bot run" ||
			receipt.person !== person ||
			receipt.session !== session ||
			receipt.bot !== bot ||
			receipt.phase === "removed" ||
			receipt.status === "withdrawn"
		)
			return;
	}
	const bots = await ctx.get(BotStore, {});
	const binding = (await bots.bindings.one.page({ session }, 1, ctx)).items[0];
	if (origin.audience === "shared") return sharedBots.some((b) => b.bot === bot) ? shared(person) : undefined;
	if (!(await writable(ctx, session, person)) || (binding && binding.person !== person)) return;
	if (origin.audience === "group") {
		if (!binding?.chat.group || !binding.chat.members.some((b) => b.bot === bot)) return;
	} else {
		if (binding?.chat.group || !(await personalInstance(ctx, person))) return;
		if (bot !== MAIN && !(await bots.profile({ person, bot }, ctx)).profile) return;
	}
	return { person, others: [] };
}

async function evaluate(
	ctx: Scope,
	things: Reference<typeof Things>,
	keep: MachineKeep,
	session: SessionId,
	who: Audience,
	op: Operation,
): Promise<Decision> {
	const { person, others } = who;
	const actor = { kind: "person" as const, person };
	const agent = { kind: "agent" as const, session };
	switch (op.kind) {
		case "turn":
			return granted;
		case "browser":
			// 群聊与共享机只使用本次请求独立的浏览器环境，不能接管会话里已登录的标签。
			if (who.publicRoom !== undefined || others.length > 0 || !(await personalInstance(ctx, person)))
				return { allowed: true, actor: person };
			return (await writable(ctx, session, person)) ? granted : { allowed: true, actor: person };
		case "owner":
			// 只有机主独享的回传范围可以使用绑定在本机账号上的工具。
			return others.length === 0 && (await personalInstance(ctx, person)) && (await writable(ctx, session, person))
				? granted
				: refused("account");
		case "spawn": {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(agent) });
			return access.answer.value?.ticks.includes("spawn") ? granted : refused("resource");
		}
		case "paper":
			return who.publicRoom &&
				!(await (await ctx.get(RoomStore, {})).readOnly.one.page({ session, person }, 1, ctx)).items.length
				? granted
				: refused("resource");
		case "machine": {
			const { machine } = op;
			if (!machineAvailable(agent, await machineAnswer(things, session, machine, agent, ctx)))
				return refused("resource");
			const at = { workspace: session, machine };
			// 能传任意命令的进程等同于使用整个执行账号。只读文件夹绝不能通过 cwd 升级为 Use。
			const reaches = await Promise.all(
				[person, ...others].map((id) => placeReachNow(things, at, { kind: "person", person: id }, ctx, true)),
			);
			if (reaches[0]?.kind === "none" || (op.action !== "read" && reaches[0]?.kind !== "use"))
				return refused("resource");
			const delegated = who.publicRoom !== undefined || others.length > 0 || !(await personalInstance(ctx, person));
			if (delegated && op.folder) {
				const host = await reachMachine(things, keep, session, machine, ctx);
				if (!host) return refused("resource");
				// 从服务端重新取当前会话的工作目录，不能把旧任务、任意 cwd、家目录或实例目录当作项目。
				const folders = await foldersNow(await ctx.get(PlaceFoldersOf, at), ctx);
				const root = await host.env.canonicalPath(op.folder, ctx);
				if (
					!root.ok ||
					!folders.includes(root.value) ||
					inFolders([root.value], host.home) ||
					host.hidden.some((path) => inFolders([root.value], path) || inFolders([path], root.value))
				)
					return refused("resource");
				if (reaches.some((r) => r.kind === "none" || (r.kind === "read" && !inFolders(r.folders, root.value))))
					return refused("audience");
				if (op.action === "execute") {
					const device = await things.answerOf(
						{ workspace: session, thing: machine, callerKey: callerKeyOf(agent) },
						ctx,
					);
					if (device?.kind !== ThisDevice.name || !["darwin", "linux"].includes(process.platform))
						return refused("resource");
					return { allowed: true, actor: person, project: { root: root.value, machine } };
				}
				if (!op.path) return refused("resource");
				const real = await host.env.canonicalPath(op.path, ctx);
				if (real.ok)
					return inFolders([root.value], real.value) ? { allowed: true, path: real.value } : refused("resource");
				// 新文件尚无真实路径。沿上级回查最近的真实目录，拒绝悬空链接。
				return op.action === "write" &&
					real.error.code === "not_found" &&
					(await missingInside(host, [root.value], op.path, ctx))
					? granted
					: refused("resource");
			}
			if (delegated && op.action === "execute") return refused("account");
			if (!delegated && reaches.every((r) => r.kind === "use")) return granted;
			if (op.action === "execute" || !op.path) return refused("audience");
			const host = await reachMachine(things, keep, session, machine, ctx);
			if (!host) return refused("resource");
			// 群里的文件引用还可能位于本会话上传目录。即使拥有机器使用权，引用也不得展开其他目录。
			if (delegated) {
				const folders = await foldersNow(await ctx.get(PlaceFoldersOf, at), ctx);
				const path = await reachablePath(host, { kind: "read", folders }, session, op.path, ctx);
				return reaches.some((r) => r.kind === "none") ? refused("audience") : { allowed: true, path };
			}
			let path = op.path;
			for (const reach of reaches) {
				if (reach.kind === "none") return refused("audience");
				if (reach.kind === "read") path = await reachablePath(host, reach, session, path, ctx);
			}
			return { allowed: true, path };
		}
		case "thing":
		case "workspace":
		case "connection": {
			const thing = op.kind === "workspace" ? op.workspace : op.thing;
			let workspace = op.kind === "connection" ? session : (op.workspace ?? session);
			const answer = (caller: typeof actor | typeof agent) =>
				things.answerOf(
					{ workspace, thing, callerKey: callerKeyOf(caller), delegated: caller.kind === "person" },
					ctx,
				);
			let runner = await answer(agent);
			if (!runner && op.kind === "thing" && op.workspace === undefined) {
				// 与 getThingWith 一致，先从会话打开，只有打不开才回到对象所在工作区。
				workspace = (await ctx.get(ThingPlace, { thing: op.thing })).workspace.value;
				runner = await answer(agent);
			}
			const mine = await answer(actor);
			if (op.kind === "connection") {
				if (!runner?.ticks.includes("use") || !mine?.ticks.includes("edit")) return refused("account");
				const server = idOf(McpServerKind, { thing: op.thing, kind: runner.kind, implements: runner.implements });
				if (!server) return refused("account");
				const account = await (await ctx.get(McpAccounts, {})).match({ server, person }, ctx);
				if (account === "managed")
					return !others.length && (await personalInstance(ctx, person)) && (await writable(ctx, session, person))
						? { allowed: true, actor: person, managed: true }
						: refused("account");
				if (account !== "own") return refused("account");
				const shared = await Promise.all(
					others.map(async (id) => (await answer({ kind: "person", person: id }))?.ticks.includes("read")),
				);
				return shared.every(Boolean) ? { allowed: true, actor: person } : refused("audience");
			}
			if (!runner?.ticks.includes(op.tick) || !mine?.ticks.includes(op.tick)) return refused("resource");
			const visible = await Promise.all(
				others.map(async (id) => (await answer({ kind: "person", person: id }))?.ticks.includes("read")),
			);
			return visible.every(Boolean) ? granted : refused("audience");
		}
	}
}

export function serveBotAccess(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		BotAccess,
		({ session }, _p, _a, self) => {
			const things = self.get(Things, {});
			const machines = self.registry(MachineConnections);
			return {
				check: async ({ origin, operations }, ctx) => {
					const who = await source(ctx, session, origin);
					if (!who) return refused("sender");
					let result = granted;
					for (const op of [...(origin.kind === "chat" ? (origin.resources ?? []) : []), ...operations]) {
						result = await evaluate(ctx, things, machines.value, session, who, op);
						if (!result.allowed) return result;
					}
					return result;
				},
				append: async ({ origin, note }, ctx) => {
					const who = await source(ctx, session, origin);
					if (!who) return refused("sender");
					const check = await evaluate(ctx, things, machines.value, session, who, { kind: "paper" });
					if (!check.allowed) return check;
					const author = (await (await ctx.get(People, {})).persons.ofIds.page({ persons: [who.person] }, 1, ctx))
						.items[0];
					if (!author) return refused("sender");
					await (await ctx.get(RoomStore, {})).note({ session, author, note }, ctx);
					return granted;
				},
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("hooty: only this session's worker checks bot access"),
				),
		},
	);
}
