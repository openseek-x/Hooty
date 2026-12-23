// Hooty：云端在长连接上说“团队里的人变了”，电脑马上重新拉一次名单，不用等 5 分钟。

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AllPeople, BACKGROUND_CONTEXT as context, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ORGANIZATION } from "../../../test/radius-stand-in.ts";
import { eventually } from "../../../test/until.ts";
import type { RadiusAccessValue } from "../contract.server.ts";
import { rosterChanged, untilRosterDue } from "../roster-hint.ts";
import { type RemoteWorld, remoteWorld } from "./remote-world.ts";

const LONG = 60_000;

function access(): RadiusAccessValue {
	return { gateway: "https://cloud.test", principal: "me", organization: "org", token: async () => "bearer" };
}

/** 等了多少毫秒。 */
async function took(work: Promise<void>): Promise<number> {
	const since = performance.now();
	await work;
	return performance.now() - since;
}

describe("等下一次拉名单", () => {
	it("没人说变了，就等到时间", async () => {
		const waited = await took(untilRosterDue(access(), 60, context));
		assert.ok(waited >= 55 && waited < 900, String(waited));
	});

	it("等的时候、拉的时候说变了，都会提前；说好几次只算一次；别的登录不受影响", async () => {
		const [one, other] = [access(), access()];
		const waiting = took(untilRosterDue(one, LONG, context));
		const calm = took(untilRosterDue(other, 1_500, context));
		for (let i = 0; i < 5; i++) rosterChanged(one);
		const waited = await waiting;
		assert.ok(waited < 1_400, String(waited));
		// 已经算过了，下一次照常等。
		assert.ok((await took(untilRosterDue(one, 60, context))) < 900);
		rosterChanged(one);
		assert.ok((await took(untilRosterDue(one, LONG, context))) < 1_400);
		assert.ok((await calm) >= 1_450);
	});

	it("退出登录时马上停，不当成变了", async () => {
		for (const hinted of [false, true]) {
			const one = access();
			const stop = new AbortController();
			if (hinted) rosterChanged(one);
			const waiting = untilRosterDue(one, LONG, withAbortSignal(stop.signal, context));
			setTimeout(() => stop.abort(), 20);
			await assert.rejects(waiting);
		}
	});
});

describe("连着云端的电脑", () => {
	let w: RemoteWorld;

	beforeEach(async () => {
		w = await remoteWorld();
	});
	afterEach(() => w?.close());

	const roster = (...names: string[]) =>
		w.relay.oauth.rosters.set(ORGANIZATION, {
			status: 200,
			body: {
				ok: true,
				members: names.map((name) => ({
					user_id: name,
					email: `${name}@example.test`,
					display_name: name,
					groups: [],
				})),
			},
		});

	const people = () =>
		w.managing(async (_account, ctx) => {
			const { list } = await ctx.get(AllPeople, {});
			return (await until(list, () => true, ctx)).rows.map(({ name }) => name);
		});

	it("听到就拉新的名单；断线期间漏听的，重连后补上", async () => {
		roster("小安");
		await w.online();
		await (await w.relay.connected()).send(JSON.stringify({ version: 2, type: "roster_changed" }));
		await eventually(people, (names) => names.includes("小安"));

		roster("小安", "小博");
		(await w.relay.connected()).send(JSON.stringify({ version: 2, type: "roster_changed" }));
		await eventually(people, (names) => names.includes("小博"));

		roster("小博", "小猫");
		w.relay.drop();
		await eventually(people, (names) => names.includes("小猫") && !names.includes("小安"));
	});
});
