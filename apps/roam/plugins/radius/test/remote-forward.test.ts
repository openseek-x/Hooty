// This device's forwards on the host link (`remote-forward.ts`, `remote-link.ts`) on Pi Roam's real server against a
// fake relay (`remote-world.ts`), with a program of the case's own on a port of `localhost`: the owner reaches a
// forward, HTTP and WebSocket, bodies both ways, the program seeing its own host and origin, the public origin
// forwarded, its cookies and its `Set-Cookie` (never its own `x-radius-admit`); a redirect to the program's own address
// points at the forward's origin; nobody signed in reaches only a forward the owner shared, anyone else none, and an
// unknown forward or Pi Roam's own port looks unknown (404, 1008); another page's WebSocket or post is refused with the
// owner's access; a visitor's channels end once the share stops, and visitors hold at most `VISITORS.ws` WebSockets at
// once; a port nothing listens on answers 502.
// One Pi and host link: no case changes the registration or the relay. Each starts its own program and closes
// its forwards afterwards (a later program may get the same port).

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Forward, Opened, Share } from "@earendil-works/pi-roam/v1/ports";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type ForwardCarrier, ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { ids, within } from "@earendil-works/pi-roam/v1/testing";
import type { WebSocket } from "ws";
import { ORGANIZATION } from "../../../test/radius-stand-in.ts";
import { onlyBuiltIns } from "../../../test/support.ts";
import { DeviceForwardsStore } from "../device-forwards.ts";
import { VISITORS } from "../remote-forward.ts";
import { forwardOrigin, named, OWNER, type SocketAnswer } from "./fake-relay.ts";
import { type Program, startProgram } from "./forward-program.ts";
import { RADIUS_BUILT_INS } from "./radius-world.ts";
import { type RemoteWorld, remoteWorld } from "./remote-world.ts";

let w: RemoteWorld;
let program: Program;

before(async () => {
	w = await remoteWorld({ leaveOut: onlyBuiltIns(...RADIUS_BUILT_INS) });
	await w.online();
});

after(() => w?.close());

beforeEach(async () => {
	program = await startProgram();
});

afterEach(async () => {
	try {
		const { carrier, machine } = await device();
		for (const { forward } of (await carrier.read(machine, context)).forwards)
			await carrier.close(machine, forward, context);
		assert.deepEqual(w.t.errors, []);
	} finally {
		await program?.close();
	}
});

/** Opened by a person in Settings. */
const BY_PERSON: Opened = { kind: "person", person: ids.person("p1") };

/** This device's carrier and its machine id. */
async function device(): Promise<{ carrier: ForwardCarrier; machine: MachineId }> {
	const carrier = (await w.t.host.registry(ForwardCarriers, context)).value.get(ThisDevice.name)!.value;
	const thing: ThingId = await w.t.host.root(
		async (ctx) =>
			until(
				(await ctx.get(OneThing, { kind: ThisDevice.name })).thing,
				(id) => id !== "",
				within("This device", ctx),
			),
		context,
	);
	// This device's id, as the things layer made it.
	return { carrier, machine: thing as MachineId };
}

/** Opens `port` (the program's by default) as a person. */
async function forwardOf(options: { readonly port?: number } = {}): Promise<Forward> {
	const { carrier, machine } = await device();
	return carrier.open(machine, { port: options.port ?? program.port, opened: BY_PERSON }, context);
}

/** Hooty：公开分享转发 `forward` 一小时。 */
async function shareOf({ forward, port }: Forward): Promise<Share> {
	const { carrier, machine } = await device();
	return carrier.shares!.open({ forward, port, mode: "public", until: { seconds: 3600 } }, context, machine);
}

/** `connection_open`'s fields of a channel to `forward` at its origin, as the owner. */
function toForward(forward: string): Readonly<Record<string, unknown>> {
	return { forward, public_origin: forwardOrigin(forward) };
}

/** Hooty：没登录的访客从分享 `share`（`undefined`：云端没说是哪个）来看 `forward`。 */
function asVisitor(forward: string, share: string | undefined): Readonly<Record<string, unknown>> {
	return { forward, share, public_origin: "http://pub--test.radius.localhost:8787", principal: undefined };
}

describe("the owner's channels", () => {
	it("reach the program with its own host and origin, the public origin forwarded, the cookies both ways", async () => {
		const { forward } = await forwardOf();
		const origin = forwardOrigin(forward);
		const body = Buffer.alloc(300 * 1024, 97);
		const answer = await w.relay.http(
			{
				method: "POST",
				path: "/echo?x=1",
				headers: [
					["Origin", origin],
					["Cookie", "app=1"],
					["X-Forwarded-For", "203.0.113.9"],
					["X-Pi-Radius-Principal", "someone"],
					["Content-Length", String(body.byteLength)],
				],
				body,
			},
			{ open: toForward(forward), window: 16 * 1024 },
		);
		assert.equal(answer.kind === "response" && answer.status, 200);
		const seen = JSON.parse(answer.kind === "response" ? answer.body.toString("utf8") : "null");
		assert.deepEqual(seen, {
			method: "POST",
			path: "/echo?x=1",
			host: `localhost:${program.port}`,
			origin: `http://localhost:${program.port}`,
			cookie: "app=1",
			forwardedHost: new URL(origin).host,
			forwardedProto: "http",
			forwardedFor: null,
			mark: null,
			bytes: 300 * 1024,
		});
		assert.equal(answer.kind === "response" && answer.headers.get("set-cookie"), "app=2; Path=/");
		assert.equal(answer.kind === "response" && answer.headers.get("x-radius-admit"), null, "a forward admits no one");
		assert.equal(answer.kind === "response" && answer.headers.get("x-radius-unserved"), null, "网站冒充不了没启动");
		const big = await w.relay.http({ method: "GET", path: "/big" }, { open: toForward(forward), window: 64 * 1024 });
		assert.equal(big.kind === "response" && big.body.byteLength, 1024 * 1024, "a body larger than the window back");
	});

	it("points a redirect to the program's own address at the forward's origin", async () => {
		const { forward } = await forwardOf();
		const answer = await w.relay.http({ method: "GET", path: "/redirect" }, { open: toForward(forward) });
		assert.equal(answer.kind === "response" && answer.status, 302);
		assert.equal(
			answer.kind === "response" && answer.headers.get("location"),
			`${forwardOrigin(forward)}/next?a=1`,
			"the redirect at the forward's origin",
		);
	});

	it("pipe a WebSocket both ways", async () => {
		const { forward } = await forwardOf();
		const answer = await w.relay.socket("/ws", [["Origin", forwardOrigin(forward)]], toForward(forward));
		assert.equal(answer.kind, "paired");
		const socket = (answer as Extract<typeof answer, { kind: "paired" }>).socket;
		socket.send("hello");
		assert.equal(await nextMessage(socket), "hello");
		socket.close();
	});

	it("are refused from another page: its WebSocket, its post", async () => {
		const { forward } = await forwardOf();
		const stranger = forwardOrigin("other", "public");
		assert.equal(
			refusal(await w.relay.socket("/ws", [["Origin", stranger]], toForward(forward))),
			1008,
			"another page's WebSocket refused",
		);
		const post = await w.relay.http(
			{ method: "POST", path: "/echo", headers: [["Origin", stranger]] },
			{ open: toForward(forward) },
		);
		assert.equal(post.kind === "response" && post.status, 403, "another Radius page posts nothing");
		const sibling = await w.relay.socket("/ws", [["Origin", forwardOrigin("sibling1")]], toForward(forward));
		assert.equal(sibling.kind, "paired", "a sibling forward's page may");
		if (sibling.kind === "paired") sibling.socket.close();
	});
});

describe("who reaches a forward", () => {
	it("nobody signed in only through a share that stands, of this very forward", async () => {
		const row = await forwardOf();
		const { forward } = row;
		const get = async (open: Readonly<Record<string, unknown>>) => {
			const answer = await w.relay.http({ method: "GET", path: "/echo" }, { open });
			return answer.kind === "response" ? answer.status : undefined;
		};
		assert.equal(await get(asVisitor(forward, undefined)), 404, "a private forward looks unknown");
		assert.equal(await get(asVisitor(forward, "made-up")), 404, "云端说有、这里没确认过的分享不算");
		assert.equal(refusal(await w.relay.socket("/ws", [], asVisitor(forward, undefined))), 1008);
		const { id } = await shareOf(row);
		assert.equal(await get(asVisitor(forward, id)), 200, "a shared forward answers anyone");
		assert.equal(await get(asVisitor(forward, undefined)), 404, "没说是哪个分享的不行");
		const other = await startProgram();
		try {
			const { forward: beside } = await forwardOf({ port: other.port });
			assert.equal(await get(asVisitor(beside, id)), 404, "这个分享打不开别的端口");
		} finally {
			await other.close();
		}
	});

	it("anyone else than the owner never, shared or not", async () => {
		const row = await forwardOf();
		const { id } = await shareOf(row);
		const other = { kind: "user", id: "principal-2", organization_id: ORGANIZATION };
		for (const principal of [other, { ...OWNER, organization_id: "org-other" }]) {
			for (const open of [toForward(row.forward), asVisitor(row.forward, id)]) {
				const answer = await w.relay.http({ method: "GET", path: "/echo" }, { open: { ...open, principal } });
				assert.equal(answer.kind === "response" && answer.status, 404, `unknown to ${JSON.stringify(principal)}`);
			}
		}
	});

	it("an unknown forward and Pi Roam's own port look unknown", async () => {
		const unknown = await w.relay.http({ method: "GET", path: "/" }, { open: toForward("nosuch1") });
		assert.equal(unknown.kind === "response" && unknown.status, 404);
		assert.equal(refusal(await w.relay.socket("/", [], toForward("nosuch1"))), 1008);
		// Stored past the carrier, which refuses it: the link never reaches Pi Roam itself.
		const own = await w.t.host.root(
			async (ctx) => (await ctx.get(DeviceForwardsStore, {})).open({ port: w.t.port, opened: BY_PERSON }, ctx),
			context,
		);
		const answer = await w.relay.http({ method: "GET", path: "/" }, { open: toForward(own.forward) });
		assert.equal(answer.kind === "response" && answer.status, 404, "Pi Roam's own port looks unknown");
	});

	it("ends a visitor's WebSocket and stream once the share stops, never the owner's", async () => {
		const row = await forwardOf();
		const { id } = await shareOf(row);
		const visitor = await paired(asVisitor(row.forward, id));
		const owner = await paired(toForward(row.forward));
		const started = Promise.withResolvers<void>();
		const open = asVisitor(row.forward, id);
		const stream = w.relay.http({ method: "GET", path: "/events" }, { open, started: started.resolve });
		await named(started.promise, "the stream's first event");
		const { carrier, machine } = await device();
		const closed = new Promise<number>((resolve) => visitor.on("close", resolve));
		await carrier.shares!.stop({ forward: row.forward, share: id }, context, machine);
		await named(closed, "the visitor's socket closed");
		assert.equal((await named(stream, "the visitor's stream ended")).kind, "closed");
		owner.send("still here");
		assert.equal(await nextMessage(owner), "still here");
		owner.close();
		assert.equal(refusal(await w.relay.socket("/ws", [], asVisitor(row.forward, id))), 1008, "停了的进不来");
	});

	it("Hooty：转发关掉以后，主人和访客开着的连接都断", async () => {
		const row = await forwardOf();
		const { id } = await shareOf(row);
		const open = await Promise.all([paired(asVisitor(row.forward, id)), paired(toForward(row.forward))]);
		const closed = open.map((socket) => new Promise<number>((resolve) => socket.on("close", resolve)));
		const { carrier, machine } = await device();
		await carrier.close(machine, row.forward, context);
		await named(Promise.all(closed), "both sockets closed");
	});

	it("lets visitors hold at most `VISITORS.ws` WebSockets at once", async () => {
		const row = await forwardOf();
		const { id } = await shareOf(row);
		const sockets: WebSocket[] = [];
		for (let at = 0; at < VISITORS.ws; at++) sockets.push(await paired(asVisitor(row.forward, id)));
		assert.equal(refusal(await w.relay.socket("/ws", [], asVisitor(row.forward, id))), 1008, "one more refused");
		sockets.push(await paired(toForward(row.forward)));
		for (const socket of sockets) socket.close();
	});
});

describe("a port nothing listens on", () => {
	it("answers 502 saying so", async () => {
		const port = program.port;
		await program.close();
		const { forward } = await forwardOf({ port });
		const answer = await w.relay.http({ method: "GET", path: "/" }, { open: toForward(forward) });
		assert.equal(answer.kind === "response" && answer.status, 502);
		assert.match(answer.kind === "response" ? answer.body.toString("utf8") : "", /Nothing is listening on port/);
		assert.equal(answer.kind === "response" && answer.headers.get("x-radius-unserved"), "1", "云端据此说没启动");
	});
});

/** The Pi's socket of a WebSocket channel to `/ws` opened with `open`. */
async function paired(open: Readonly<Record<string, unknown>>): Promise<WebSocket> {
	const answer = await w.relay.socket("/ws", [], open);
	assert.equal(answer.kind, "paired");
	return (answer as Extract<SocketAnswer, { kind: "paired" }>).socket;
}

/**
 * A WebSocket channel's refusal code, or `"paired"` (its socket closed): never the answer itself, whose socket an
 * assertion's diff would walk.
 */
function refusal(answer: SocketAnswer): number | undefined | "paired" {
	if (answer.kind === "refused") return answer.code;
	answer.socket.close();
	return "paired";
}

/** `socket`'s next message as text. */
function nextMessage(socket: WebSocket): Promise<string> {
	return named(
		new Promise((resolve) => socket.once("message", (data: Buffer) => resolve(data.toString()))),
		"a message",
	);
}
