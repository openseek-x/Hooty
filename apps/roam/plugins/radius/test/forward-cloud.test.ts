// Hooty：端口和云端对账、对外分享（`forward-cloud.ts`），真的 Pi 服务器连着假中继（`fake-relay.ts`、`fake-forwards.ts`），
// 网站是单独的进程（`forward-program.ts`）：名单带版本报上去，被抢先了就重读再报；没说能分享的旧网关什么都不收；
// 分享按云端的钟过期，密码只交给云端；没说清换掉哪个就不能再开；停止先在本机生效，云端连不上也一样，连上以后接着停；
// 回答丢了的分享不会留着；重启后有效的照旧、停了的不复活；端口换成别的程序就停，同一个网站重启不停；
// 关闭远程访问、关闭转发都停掉分享，再打开不恢复。

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Forward, Opened, Share } from "@earendil-works/pi-roam/v1/ports";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type ForwardCarrier, ForwardCarriers, type ShareOpen } from "@earendil-works/pi-roam/v1/server/ports";
import { ids, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { onlyBuiltIns } from "../../../test/support.ts";
import { type Program, startProgram } from "./forward-program.ts";
import { RADIUS_BUILT_INS } from "./radius-world.ts";
import { type RemoteWorld, remoteWorld } from "./remote-world.ts";

const BY: Opened = { kind: "person", person: ids.person("p1") };
const PASSWORD = "correct horse battery";

let w: RemoteWorld;
let site: Program;
let folder: string;

beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "hooty-forward-")));
	[w, site] = await Promise.all([
		remoteWorld({ leaveOut: onlyBuiltIns(...RADIUS_BUILT_INS) }),
		startProgram({ cwd: folder }),
	]);
});

afterEach(async () => {
	await site?.close();
	await w?.close();
	await rm(folder, { recursive: true, force: true });
});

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

async function forwardOf(port = site.port): Promise<Forward> {
	const { carrier, machine } = await device();
	return carrier.open(machine, { port, opened: BY }, context);
}

async function share({ forward, port }: Forward, more: Partial<ShareOpen> = {}): Promise<Share> {
	const { carrier, machine } = await device();
	return carrier.shares!.open({ forward, port, mode: "public", until: { seconds: 3600 }, ...more }, context, machine);
}

/** 等到 `done` 成立，每 20 毫秒看一次；等不到由用例的时限结束。 */
async function eventually(done: () => boolean | Promise<boolean>): Promise<void> {
	while (!(await done())) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** 转发 `forward` 现在显示的分享。 */
async function shown(forward: string): Promise<Share | undefined> {
	const { carrier, machine } = await device();
	return (await carrier.read(machine, context)).forwards.find((row) => row.forward === forward)?.share;
}

/** 访客从分享 `id` 打开网站得到的状态码。 */
async function visit(forward: string, id: string): Promise<number | undefined> {
	const open = { forward, share: id, principal: undefined, public_origin: "http://pub--x.radius.localhost:8787" };
	const answer = await w.relay.http({ method: "GET", path: "/echo" }, { open });
	return answer.kind === "response" ? answer.status : undefined;
}

const asked = (what: string) =>
	w.relay.forwards.requests.filter((request) => `${request.method} ${request.what}` === what);

describe("对账", () => {
	it("把端口名单报上去，被抢先了就重读再报", async () => {
		await w.online();
		const cloud = w.relay.forwards;
		cloud.beforePut = () => {
			cloud.version += 5;
		};
		const row = await forwardOf();
		await eventually(() => cloud.list.length === 1);
		assert.deepEqual(cloud.list, [{ forward: row.forward, port: site.port, name: "" }]);
		assert.equal(asked("PUT forwards").length, 2, "第一次版本不对，重来一次");
		const { carrier, machine } = await device();
		await carrier.close(machine, row.forward, context);
		await eventually(() => cloud.list.length === 0);
	});

	it("没说能分享的旧网关：不报名单，也不能分享", async () => {
		w.relay.policy = undefined;
		await w.online();
		const row = await forwardOf();
		await refused(share(row), "invalid", "shareUnsupported");
		assert.deepEqual(w.relay.forwards.requests, []);
		const { carrier, machine } = await device();
		const { status } = await carrier.read(machine, context);
		assert.deepEqual(status.kind === "ready" && status.link?.modes, []);
	});

	it("只说了密码分享的网关，不能公开分享", async () => {
		w.relay.policy = "owner, password";
		await w.online();
		const row = await forwardOf();
		await refused(share(row), "invalid", "shareUnsupported");
		assert.equal((await share(row, { mode: "password", password: PASSWORD })).mode, "password");
	});
});

describe("开分享", () => {
	it("显示链接和截止时间，密码只交给云端，到云端的时间就过期", async () => {
		w.relay.forwards.ahead = 7200;
		await w.online();
		const row = await forwardOf();
		const made = await share(row, { mode: "password", password: PASSWORD, until: { seconds: 60 } });
		const kept = w.relay.forwards.shareOf(row.forward)!;
		assert.equal(kept.password, PASSWORD);
		assert.equal(made.expiresAt, kept.expires_at * 1000);
		assert.deepEqual(await shown(row.forward), made);
		const { carrier, machine } = await device();
		assert.ok(!JSON.stringify(await carrier.read(machine, context)).includes(PASSWORD));
		assert.equal(await visit(row.forward, made.id), 200);
		// 云端的钟又走了一分钟，这台电脑没走。
		w.relay.forwards.ahead += 61;
		w.relay.drop();
		await eventually(async () => (await shown(row.forward))?.state === "expired");
		await w.relay.connected();
		assert.equal(await visit(row.forward, made.id), 404);
	});

	it("端口上没有程序、密码太短、端口对不上时不开", async () => {
		await w.online();
		const row = await forwardOf();
		await refused(share(row, { mode: "password", password: "short" }), "invalid", "sharePassword");
		await refused(share({ ...row, port: 5173 }), "invalid", "shareStale");
		await site.close();
		await refused(share(row), "invalid", "shareNotRunning");
		assert.deepEqual(w.relay.forwards.shares, []);
	});

	it("同时只有一个：不说换掉哪个就不开，换了以后旧的打不开", async () => {
		await w.online();
		const row = await forwardOf();
		const first = await share(row);
		await refused(share(row), "invalid", "shareStale");
		assert.equal(await visit(row.forward, first.id), 200, "没换成，原来的照旧");
		const second = await share(row, { mode: "password", password: PASSWORD, replaces: first.id });
		assert.notEqual(second.url, first.url);
		assert.equal(await visit(row.forward, first.id), 404);
		assert.equal(await visit(row.forward, second.id), 200);
	});

	it("回答丢了，云端已经开了的会停掉，不会留着没人知道的分享", async () => {
		await w.online();
		const row = await forwardOf();
		await eventually(() => w.relay.forwards.list.length === 1);
		w.relay.forwards.losing = true;
		await assert.rejects(share(row));
		w.relay.forwards.losing = false;
		const lost = w.relay.forwards.shareOf(row.forward)!;
		w.relay.drop();
		await eventually(() => lost.state === "revoked");
		assert.equal(await visit(row.forward, lost.id), 404);
	});
});

describe("改和停", () => {
	it("改截止时间和密码，拿着旧版本的改不动", async () => {
		await w.online();
		const row = await forwardOf();
		const { carrier, machine } = await device();
		const made = await share(row, { mode: "password", password: PASSWORD });
		const change = { forward: row.forward, share: made.id, version: made.version };
		const later = await carrier.shares!.change({ ...change, until: { seconds: 86_400 } }, context, machine);
		assert.ok(later.expiresAt > made.expiresAt);
		assert.equal(later.url, made.url);
		await refused(
			carrier.shares!.change({ ...change, password: "another one" }, context, machine),
			"invalid",
			"shareStale",
		);
		assert.equal(w.relay.forwards.shareOf(row.forward)!.password, PASSWORD);
		await carrier.shares!.change({ ...change, version: later.version, password: "another one" }, context, machine);
		assert.equal(w.relay.forwards.shareOf(row.forward)!.password, "another one");
	});

	it("云端连不上也马上停，连上以后接着告诉它", async () => {
		await w.online();
		const row = await forwardOf();
		const made = await share(row);
		await eventually(() => asked("GET forwards").length > 1);
		w.relay.forwards.failing = 503;
		const { carrier, machine } = await device();
		await carrier.shares!.stop({ forward: row.forward, share: made.id }, context, machine);
		assert.equal((await shown(row.forward))?.state, "revoked");
		assert.equal(await visit(row.forward, made.id), 404);
		assert.equal(w.relay.forwards.shareOf(row.forward)!.state, "live", "云端还不知道");
		w.relay.forwards.failing = undefined;
		w.relay.drop();
		await eventually(() => w.relay.forwards.shareOf(row.forward)!.state === "revoked");
	});

	it("重启以后有效的照旧，停了的不复活", async () => {
		await w.online();
		const other = await startProgram();
		try {
			const [row, beside] = [await forwardOf(), await forwardOf(other.port)];
			const [made, stopped] = [await share(row), await share(beside)];
			w.relay.forwards.failing = 503;
			const { carrier, machine } = await device();
			await carrier.shares!.stop({ forward: beside.forward, share: stopped.id }, context, machine);
			w.t = await w.t.restart(context);
			await w.relay.connected();
			assert.equal(await visit(beside.forward, stopped.id), 404, "云端还说有效，这里不认");
			assert.equal(await visit(row.forward, made.id), 200);
			w.relay.forwards.failing = undefined;
			w.relay.drop();
			await eventually(() => w.relay.forwards.shareOf(beside.forward)!.state === "revoked");
			assert.equal(w.relay.forwards.shareOf(row.forward)!.state, "live");
		} finally {
			await other.close();
		}
	});

	it("同一个网站重启不停，端口换成别的程序就停", async () => {
		await w.online();
		const row = await forwardOf();
		const made = await share(row);
		const { port } = site;
		await site.close();
		assert.equal(await visit(row.forward, made.id), 502, "没启动");
		site = await startProgram({ port, cwd: folder });
		assert.equal(await visit(row.forward, made.id), 200);
		await site.close();
		site = await startProgram({ port, cwd: tmpdir() });
		assert.equal(await visit(row.forward, made.id), 404, "另一个文件夹里的程序");
		assert.equal((await shown(row.forward))?.state, "changed");
		await eventually(() => w.relay.forwards.shareOf(row.forward)!.state === "revoked");
	});

	it("关闭远程访问和关闭转发都停掉分享，再打开不恢复", async () => {
		await w.online();
		const row = await forwardOf();
		const made = await share(row);
		await w.setRemote(false);
		await eventually(() => w.relay.forwards.shareOf(row.forward)!.state === "revoked");
		await w.online();
		assert.equal(await visit(row.forward, made.id), 404);
		const again = await share(row);
		const { carrier, machine } = await device();
		await carrier.close(machine, row.forward, context);
		await eventually(() => w.relay.forwards.shareOf(row.forward)!.state === "revoked");
		const reopened = await forwardOf();
		assert.equal(await shown(reopened.forward), undefined, "重新转发的端口没有分享");
		assert.equal(await visit(reopened.forward, again.id), 404);
	});
});
