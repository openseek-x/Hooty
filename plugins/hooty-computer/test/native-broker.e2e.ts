import assert from "node:assert/strict";
import { it } from "node:test";
import { randomUUID } from "node:crypto";
import { nativePilot } from "./native-setup.ts";

it("signed relay: validate every sealed identity without launching, reject unknown targets and extra fields", async (t) => {
	const inventory = nativePilot();
	assert.ok(inventory.entries.length >= 2);
	const probe = async (slot: string, extra: Record<string, string> = {}) => {
		const relay = inventory.relay();
		try {
			return await relay.send({ op: "preflight", slot, ...extra });
		} finally {
			relay.close();
		}
	};
	for (const { slot } of inventory.entries) {
		const status = await probe(slot);
		const ready = JSON.stringify(status) === '{"status":"appGrantRequired"}';
		if (!ready) assert.deepEqual(status, { status: "missingSystemPermission" });
		if (process.env.HOOTY_COMPUTER_NATIVE_TEST === "native-ax-test")
			assert.ok(ready, "Only the signed Native Pilot can run AX acceptance");
		t.diagnostic(
			ready
				? "signed identity: app grant still required"
				: "signed identity: missing AX, preflight only",
		);
	}
	for (const slot of [
		randomUUID().toUpperCase(),
		"local.hooty.NativePilot",
		"com.apple.Safari",
		"../test.app",
	])
		assert.deepEqual(await probe(slot), { status: "outOfScope" });
	assert.deepEqual(await probe(inventory.entries[0].slot, { pid: "1" }), {
		status: "outOfScope",
	});
});
