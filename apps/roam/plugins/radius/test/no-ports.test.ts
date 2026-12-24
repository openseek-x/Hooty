// Hooty：云端能加机器、但不能给端口网址时，机器照常用，只是不登记端口；能给的时候才登记。

import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";
import { ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { RadiusMachine } from "../contract.ts";
import { radiusWorld } from "./radius-world.ts";

describe("机器上的端口", () => {
	const { has } = HOOTY_CLOUD;
	const { machinePorts } = has;
	after(() => {
		has.machinePorts = machinePorts;
	});
	for (const on of [false, true])
		it(on ? "云端能给网址就登记" : "云端不能给网址就不登记，机器还在", async () => {
			has.machinePorts = on;
			const w = await radiusWorld();
			try {
				await w.signIn();
				assert.ok(await w.machineOf(w.radius.add("Build box", "online")));
				const carriers = (await w.t.host.registry(ForwardCarriers, context)).value;
				assert.equal(carriers.has(RadiusMachine.name), on);
			} finally {
				await w.close();
			}
		});
});
