// Hooty：我们的云端不卖模型（`HOOTY_CLOUD.has.models`）时，不能新加它的模型服务，别家的照旧。

import assert from "node:assert/strict";
import { it } from "node:test";
import { HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";
import { builtInModelProvider } from "../contract.ts";

it("云端不卖模型时，不能新加它的模型服务，别家的照旧", (t) => {
	const { has } = HOOTY_CLOUD;
	const { models } = has;
	t.after(() => {
		has.models = models;
	});
	has.models = false;
	assert.equal(builtInModelProvider("radius").info.make, undefined);
	assert.notEqual(builtInModelProvider("openrouter").info.make, undefined);
	has.models = true;
	assert.notEqual(builtInModelProvider("radius").info.make, undefined, "卖了就能加");
});
