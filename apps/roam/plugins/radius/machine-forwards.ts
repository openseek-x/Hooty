// The Radius machine's forward carrier (`ForwardCarriers`, `/v1/server/ports`): a machine's forwards are its pi-env
// agent's (`forwards.json`, which answers while this Pi is down).
//
// This Pi tags each forward it opens (`MachineTag`, versioned), so only its own count as opened by it; anyone else's
// show with no opener. One forward per port: opening a port already forwarded changes that forward (its tag kept).
// Only Hooty issues URLs. A machine can accept a guest channel, but the cloud checks the share before opening
// each one and closes existing channels on revocation or expiry. Followed live shares are refreshed periodically.

import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	checkValue,
	type FollowObserver,
	HOOTY_CLOUD,
	int,
	lit,
	type NativeWatchable,
	obj,
	opt,
	type PiRoamPrincipal,
	type Problem,
	type Static,
	type StoreSelf,
	str,
	unknown,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type Forward, type ForwardId, type MachineForwards, Opened } from "@earendil-works/pi-roam/v1/ports";
import { type Connection, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost, type MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { type ForwardCarrier, ForwardCarriers, type ForwardOpen } from "@earendil-works/pi-roam/v1/server/ports";
import { RadiusAccess, type RadiusAccessValue } from "./contract.server.ts";
import { RadiusMachine, type RadiusMachineId } from "./contract.ts";
import { noPublic } from "./device-carrier.ts";
import {
	acceptedShare,
	answered,
	CloudList,
	CloudShare,
	checkPassword,
	refusal,
	sameList,
	sameShare,
	shareOf,
	untilOf,
} from "./forward-cloud.ts";
import { forwardable } from "./forward-ports.ts";
import { messages } from "./messages.ts";
import { problemOf, radiusError, SIGNED_OUT_FIX } from "./problems.ts";
import { Queue } from "./queue.ts";
import { checked, open, radiusRequest } from "./radius-api.ts";
import { RadiusStore } from "./store.ts";

/** What the carrier works with: the keeper and the Radius access now, a machine's connection, this Pi's id. */
export type MachineForwardsParts = {
	server(machine: MachineId, context: Context): Promise<string>;
	keep(): MachineKeep;
	access(): RadiusAccessValue | undefined;
	/** The pi-env connection behind `host`, as the connector made it. */
	connectionOf(host: MachineHost): Connection | undefined;
	/** This Pi's id (its root workspace's): what its tags carry. */
	pi(context: Context): Promise<WorkspaceId>;
};

/**
 * Contributes the Radius machines' carrier from `object` (its own, for the plugin's life), each machine's connection
 * from `connections` (the connector's); the keeper's view of the machines or the Radius access changing asks every
 * followed machine again.
 */
export function serveMachineForwards(
	object: StoreSelf<PiRoamPrincipal>,
	connections: WeakMap<MachineHost, Connection>,
): void {
	// Hooty：云端不能给端口网址时不登记，机器的设置里就没有端口这一块，AI 也不会去开。
	if (!HOOTY_CLOUD.has.machinePorts) return;
	const keep = object.registry(MachineConnections);
	const store = object.get(RadiusStore, {});
	const access = object.registry(RadiusAccess);
	const things = object.get(Things, {});
	let pi: Promise<WorkspaceId> | undefined;
	const forwards = machineForwards({
		server: async (machine, ctx) => {
			const found = await store.machines.get(machine as RadiusMachineId, ctx);
			if (!found) throw refusal("shareOffline", "machine not found");
			return found.server;
		},
		keep: () => keep.value,
		access: () => access.value,
		connectionOf: (host) => connections.get(host),
		pi: (context) => {
			pi ??= things.pi({}, context);
			return pi;
		},
	});
	object.contribute(ForwardCarriers, [forwards.carrier]);
	object.onLive(async (ctx) => {
		const changes = async <T>(source: NativeWatchable<T>) => {
			let before = source.value;
			try {
				for (;;) {
					before = await until(source, (now) => now !== before, ctx);
					await forwards.refresh(ctx);
				}
			} catch {
				// The object ended.
			}
		};
		const timer = setInterval(() => void forwards.refresh(ctx, true).catch(() => {}), 15_000);
		try {
			await Promise.all([changes(keep), changes(access)]);
		} finally {
			clearInterval(timer);
		}
	});
}

/** The carrier, and how its owner tells it the machines or the connection changed (each followed one asked anew). */
export type MachineForwardsCarrier = {
	readonly carrier: ForwardCarrier;
	refresh(context: Context, liveOnly?: boolean): Promise<void>;
};

/** A followed machine: its forwards as last asked, its followers, and its first ask. */
type Followed = { value: MachineForwards; readonly observers: Set<FollowObserver<unknown>>; asked: Promise<void> };

/** A followed machine's forwards before its first ask answered (no follower sees it: they wait for the ask). */
const NOTHING_YET: MachineForwards = { status: { kind: "ready" }, forwards: [] };

/** The Radius machines' carrier over `parts` (see the file's head). */
export function machineForwards(parts: MachineForwardsParts): MachineForwardsCarrier {
	const followed = new Map<MachineId, Followed>();
	const publish = (machine: MachineId, answered: MachineForwards) => {
		const entry = followed.get(machine);
		if (entry === undefined) return;
		const before = entry.value;
		const value = keptFrom(before, answered);
		if (value === before) return;
		entry.value = value;
		const call = { kind: "value", value, ops: changesOf(before, value), retired: false } as const;
		for (const observer of entry.observers) observer.advance(call, BACKGROUND_CONTEXT);
	};
	// 对账先取云端版本，再读机器实际列表；冲突时不把旧快照重新提交。
	const queue = new Queue();
	async function endpoint(machine: MachineId, context: Context) {
		const access = parts.access();
		if (!access) throw radiusError(messages.message("forwardsSignedOut"), SIGNED_OUT_FIX);
		const server = await parts.server(machine, context);
		return async (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", path: string, body?: object) => {
			if (access !== parts.access()) throw refusal("shareOffline", "account changed");
			return radiusRequest(
				access.gateway,
				await access.token(context),
				method,
				`/v1/servers/${encodeURIComponent(server)}/${path}`,
				context,
				body,
			);
		};
	}
	const read = async (machine: MachineId, context: Context): Promise<MachineForwards> => {
		let cloud: Static<typeof CloudList> | undefined;
		try {
			const call = await endpoint(machine, context);
			const pi = await parts.pi(context);
			let list = checked(CloudList, await answered(await call("GET", "forwards")));
			if (!list.modes) throw refusal("shareUnsupported", "server has no managed forwards");
			cloud = list;
			const agent = await agentOf(parts, machine, context);
			const rows = (await listed(agent, context)).filter((r) => forwardable(r.port));
			cloud = undefined;
			const wanted = rows.map((r) => ({ forward: r.id, port: r.port, name: r.name ?? "" }));
			if (!sameList(list, wanted))
				list = checked(
					CloudList,
					await answered(await call("PUT", "forwards", { base: list.version, forwards: wanted })),
				);
			const modes = (list.modes ?? "")
				.split(/,\s*/)
				.filter((m): m is "public" | "password" => m === "public" || m === "password");
			// 访客标记只在有授权时才有用。离线时到期或撤销的，下次连接时顺手关掉。
			for (const row of rows) {
				const share = list.forwards.find((one) => one.forward === row.id)?.share;
				if (row.public && share && share.state !== "live")
					await request(agent, "forwardSet", { id: row.id, port: row.port, public: false }, context);
			}
			const forwards = rows.map((row) => {
				const entry = list.forwards.find((one) => one.forward === row.id && one.port === row.port);
				if (!entry?.url) throw refusal("shareStale", "unsynced machine port");
				return { ...forwardOf(row, pi), url: entry.url, ...(entry.share ? { share: shareOf(entry.share) } : {}) };
			});
			return { status: { kind: "ready", link: { state: "online", modes } }, forwards };
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			return {
				status: { kind: "unavailable", link: { state: "offline", modes: [] }, problem: problemOf(error, FAILED) },
				// 云端仍可撤销，不能因为机器关了而让主人看不到有效的分享。
				forwards: (cloud?.forwards ?? []).flatMap(({ forward, port, name, share, url }) =>
					share?.state === "live"
						? [
								{
									forward: forward as ForwardId,
									port,
									name,
									opened: null,
									public: false,
									url: url ?? null,
									publicUrl: null,
									share: shareOf(share),
								},
							]
						: [],
				),
			};
		}
	};
	async function update(machine: MachineId, context: Context) {
		const got = await read(machine, context);
		publish(machine, got);
		return got;
	}
	async function rowOf(machine: MachineId, id: string, context: Context) {
		const state = await update(machine, context);
		if (state.status.kind === "unavailable") throw refusal("shareOffline", "machine sync failed");
		const row = state.forwards.find((r) => r.forward === id);
		if (!row) throw refusal("shareStale", "unknown machine port");
		return row;
	}
	// pi-env 的 public 只允许来自已校验分享的匿名通道。它没有公开域名，访问期限由网关逐请求核验。
	async function enableVisitors(machine: MachineId, forward: ForwardId, port: number, context: Context) {
		const agent = await agentOf(parts, machine, context);
		const row = (await listed(agent, context)).find((r) => r.id === forward && r.port === port);
		if (!row) throw refusal("shareStale", "changed machine port");
		if (!row.public) await request(agent, "forwardSet", { id: forward, port, public: true }, context);
	}
	return {
		carrier: {
			kind: RadiusMachine.name,
			follow: async (machine, observer, context) => {
				let entry = followed.get(machine);
				if (entry === undefined) {
					// One first ask however many attach meanwhile; until it answers nobody follows the entry yet.
					const made: Followed = { value: NOTHING_YET, observers: new Set(), asked: Promise.resolve() };
					made.asked = queue
						.run(() => read(machine, context))
						.then(
							(value) => {
								made.value = value;
							},
							(error: unknown) => {
								// Its asker went away (an abort): the next follower asks again.
								if (followed.get(machine) === made) followed.delete(machine);
								throw error;
							},
						);
					followed.set(machine, made);
					entry = made;
				}
				const kept = entry;
				await kept.asked;
				kept.observers.add(observer);
				return {
					value: kept.value,
					detach: () => {
						kept.observers.delete(observer);
						if (kept.observers.size === 0 && followed.get(machine) === kept) followed.delete(machine);
					},
				};
			},
			read: (machine, context) => queue.run(() => read(machine, context)),
			open: (machine, input: ForwardOpen, context) =>
				queue.run(async () => {
					if (input.public) throw noPublic();
					if (!forwardable(input.port)) throw refusal("blockedPort", "blocked machine port", input.port);
					const agent = await agentOf(parts, machine, context);
					const old = (await listed(agent, context)).find((r) => r.port === input.port);
					const tag = old ? { id: old.id } : { tag: tagOf(await parts.pi(context), input.opened), public: false };
					const reply = await request(
						agent,
						"forwardSet",
						{ ...tag, port: input.port, ...(input.name === undefined ? {} : { name: input.name }) },
						context,
					);
					const made = checked(AgentForward, (reply as { forward?: unknown }).forward);
					return rowOf(machine, made.id, context);
				}),
			setPublic: async (machine, input, context) => {
				if (input.public) throw noPublic();
				return queue.run(() => rowOf(machine, input.forward, context));
			},
			close: (machine, forward, context) =>
				queue.run(async () => {
					await request(await agentOf(parts, machine, context), "forwardRemove", { id: forward }, context);
					const got = await update(machine, context);
					if (got.status.kind !== "ready") throw refusal("shareOffline", "awaiting cloud close");
				}),
			shares: {
				open: (input, context, machine) =>
					queue.run(async () => {
						const row = await rowOf(machine, input.forward, context);
						if (row.port !== input.port) throw refusal("shareStale", "machine port changed");
						if (input.mode === "password") checkPassword(input.password ?? "");
						const call = await endpoint(machine, context);
						const created = checked(
							CloudShare,
							await acceptedShare(
								await call("POST", `forwards/${row.forward}/shares`, {
									port: row.port,
									mode: input.mode,
									...(input.mode === "password" ? { password: input.password } : {}),
									...untilOf(input.until),
									...(input.replaces === undefined ? {} : { replaces: input.replaces }),
								}),
							),
						);
						try {
							await enableVisitors(machine, row.forward, row.port, context);
						} catch (error) {
							const cancel = await endpoint(machine, BACKGROUND_CONTEXT);
							await (await cancel("DELETE", `shares/${encodeURIComponent(created.id)}`)).body?.cancel();
							throw error;
						}
						await update(machine, context);
						return shareOf(created);
					}),
				change: (input, context, machine) =>
					queue.run(async () => {
						if (input.password !== undefined) checkPassword(input.password);
						const call = await endpoint(machine, context);
						const changed = checked(
							CloudShare,
							await acceptedShare(
								await call("PATCH", `shares/${encodeURIComponent(input.share)}`, {
									version: input.version,
									...(input.password === undefined ? {} : { password: input.password }),
									...(input.until === undefined ? {} : untilOf(input.until)),
								}),
							),
						);
						await update(machine, context);
						return shareOf(changed);
					}),
				stop: (input, context, machine) =>
					queue.run(async () => {
						const call = await endpoint(machine, context);
						const stopped = await call("DELETE", `shares/${encodeURIComponent(input.share)}`);
						if (!stopped.ok && stopped.status !== 404) await acceptedShare(stopped);
						await stopped.body?.cancel();
						await update(machine, context);
					}),
			},
		},
		refresh: async (context, liveOnly) => {
			const pending = [];
			for (const [machine, entry] of followed) {
				if (liveOnly && !entry.value.forwards.some((row) => row.share?.state === "live")) continue;
				pending.push(queue.run(() => update(machine, context)));
			}
			await Promise.all(pending);
		},
	};
}

/** One change a follower is told (Chord's delta op, as a follow's `advance` takes it). */
type Op = Extract<Parameters<FollowObserver<unknown>["advance"]>[0], { readonly kind: "value" }>["ops"][number];

/**
 * `now` with what it shares with `before` kept: `before` itself when it says the same, else its status and each
 * forward that did not change (by id, field by field) as `before`'s objects.
 */
function keptFrom(before: MachineForwards, now: MachineForwards): MachineForwards {
	const status = sameStatus(before.status, now.status) ? before.status : now.status;
	const byId = new Map(before.forwards.map((forward) => [forward.forward, forward]));
	const forwards = now.forwards.map((forward) => {
		const was = byId.get(forward.forward);
		return was !== undefined && sameForward(was, forward) ? was : forward;
	});
	const unchanged =
		status === before.status &&
		forwards.length === before.forwards.length &&
		forwards.every((forward, at) => forward === before.forwards[at]);
	return unchanged ? before : { status, forwards };
}

/**
 * The ops that turn `before` into `after` (`keptFrom`'s: unchanged parts are `before`'s objects): the status set when
 * it changed, and the forwards between the unchanged ones at both ends spliced.
 */
function changesOf(before: MachineForwards, after: MachineForwards): Op[] {
	const ops: Op[] = [];
	if (after.status !== before.status) ops.push(["s", ["status"], after.status]);
	const [was, now] = [before.forwards, after.forwards];
	let start = 0;
	while (start < was.length && start < now.length && was[start] === now[start]) start++;
	let end = 0;
	while (
		end < was.length - start &&
		end < now.length - start &&
		was[was.length - 1 - end] === now[now.length - 1 - end]
	)
		end++;
	if (start + end < Math.max(was.length, now.length))
		ops.push(["p", ["forwards"], start, was.length - start - end, now.slice(start, now.length - end)]);
	return ops;
}

/** Whether statuses `a` and `b` say the same: the same kind, and for an unavailable one the same problem. */
function sameStatus(a: MachineForwards["status"], b: MachineForwards["status"]): boolean {
	if (a.kind === "none" || b.kind === "none") return a.kind === b.kind;
	if (a.link?.state !== b.link?.state || a.link?.modes.join() !== b.link?.modes.join()) return false;
	if (a.kind !== "unavailable" || b.kind !== "unavailable") return a.kind === b.kind;
	return sameProblem(a.problem, b.problem);
}

/** Whether problems `a` and `b` say the same: the same message (key and each parameter) and details. */
function sameProblem(a: Problem, b: Problem): boolean {
	return (
		a.details === b.details &&
		a.message.namespace === b.message.namespace &&
		a.message.key === b.message.key &&
		a.message.params.length === b.message.params.length &&
		a.message.params.every((param, at) => param === b.message.params[at])
	);
}

/** Whether forwards `a` and `b` (of one id) are the same, field by field. */
function sameForward(a: Forward, b: Forward): boolean {
	return (
		a.port === b.port &&
		a.name === b.name &&
		a.public === b.public &&
		a.url === b.url &&
		a.publicUrl === b.publicUrl &&
		(a.share === b.share || (a.share !== undefined && b.share !== undefined && sameShare(a.share, b.share))) &&
		sameOpener(a.opened, b.opened)
	);
}

/** Whether openers `a` and `b` are the same: none, the same person, or the same agent conversation. */
function sameOpener(a: Forward["opened"], b: Forward["opened"]): boolean {
	if (a === null || b === null) return a === b;
	switch (a.kind) {
		case "person":
			return b.kind === "person" && b.person === a.person;
		case "agent":
			return b.kind === "agent" && b.session === a.session && b.conversation === a.conversation;
	}
}

/** What a failure that is no problem of the plugin's says. */
const FAILED = messages.message("forwardsFailed");

/** A forward as pi-env's agent answers it (wire input: checked). */
const AgentForward = open(
	obj({
		id: str({ pattern: "^[a-z0-9]{1,24}$" }),
		port: int({ min: 1, max: 65535 }),
		name: opt(str()),
		public: bool(),
		tag: opt(unknown()),
		url: opt(str()),
		publicUrl: opt(str()),
	}),
);

/** A forward as pi-env's agent answers it (see `AgentForward`). */
type AgentForward = Static<typeof AgentForward>;

/** What `forwards` answers (wire input: checked). */
const AgentForwards = open(obj({ forwards: arr(AgentForward) }));

/**
 * What this Pi keeps with each forward it opens on a machine (pi-env's `tag`), version 1: this Pi's id, so only its own
 * count as its, and how it was opened. A later field (the forward's lifetime) is a version 2 with its migration.
 */
const MachineTag = obj({ p4: lit(1), pi: WorkspaceId, opened: Opened });

/** This Pi's tag for a forward `opened` opens. */
function tagOf(pi: WorkspaceId, opened: Opened): Static<typeof MachineTag> {
	return { p4: 1, pi, opened };
}

/** `row` as everyone sees it: opened by whom its tag says when the tag is this Pi's (`pi`), else by none. */
function forwardOf(row: AgentForward, pi: WorkspaceId): Forward {
	// Checked against `MachineTag` just before: the machine's data.
	const tag = checkValue(MachineTag, row.tag) === undefined ? (row.tag as Static<typeof MachineTag>) : undefined;
	return {
		// The agent's ids are `ForwardId`'s alphabet (checked by `AgentForward`).
		forward: row.id as ForwardId,
		port: row.port,
		name: row.name ?? "",
		public: false,
		opened: tag !== undefined && tag.pi === pi ? tag.opened : null,
		url: null,
		publicUrl: null,
	};
}

/**
 * Machine `machine`'s agent, ready for forward requests: its connection through the keeper (refused while not
 * connected, offline, or for an agent without the `forwards` feature).
 */
async function agentOf(parts: MachineForwardsParts, machine: MachineId, context: Context): Promise<Connection> {
	if (parts.access() === undefined) throw radiusError(messages.message("forwardsSignedOut"), SIGNED_OUT_FIX);
	const host = await parts.keep().reach(machine, RadiusMachine.name, context);
	const connection = host === undefined ? undefined : parts.connectionOf(host);
	if (connection === undefined) throw radiusError(FAILED, "no connection to the machine");
	const { features } = await connection.info(context.abortSignal);
	if (!(features ?? []).includes("forwards")) {
		throw radiusError(
			messages.message("machineNoForwards"),
			"the machine's pi-env agent is too old to forward ports: update pi-env on the machine",
		);
	}
	return connection;
}

/** The agent's forwards. */
async function listed(agent: Connection, context: Context): Promise<readonly AgentForward[]> {
	const reply = await request(agent, "forwards", {}, context);
	const reason = checkValue(AgentForwards, reply);
	if (reason !== undefined) throw radiusError(FAILED, `pi-env's forwards: ${reason}`);
	// Checked just before: the agent's answer.
	return (reply as Static<typeof AgentForwards>).forwards;
}

/** Asks the agent `op` with `fields`: its answer's JSON; its refusal as a problem with its words. */
async function request(
	agent: Connection,
	op: string,
	fields: Record<string, unknown>,
	context: Context,
): Promise<unknown> {
	try {
		return (await agent.request(op, fields, { signal: context.abortSignal })).json;
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		const said: Problem = problemOf(error, FAILED);
		throw radiusError(said.message, said.details);
	}
}
