import assert from "node:assert/strict";
import { it } from "node:test";
import { randomUUID } from "node:crypto";
import { permissionPilot } from "./native-setup.ts";
import { Desk } from "../host/desk.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// No valid authorize request is made by these tests. Never fabricate a click
// or assume the person wants to grant system privileges for automated QA.
it("signed permission broker: preflight does not launch or request permission", async (t) => {
	const inventory = permissionPilot();
	assert.equal(inventory.entries.length, 2);
	t.diagnostic(`verified signed broker ${inventory.version}`);
	for (const { slot } of inventory.entries) {
		const pipe = inventory.relay();
		try {
			const status = await pipe.send({ op: "preflight", slot });
			assert.ok(
				["missingSystemPermission", "appGrantRequired"].some(
					(v) => JSON.stringify(status) === JSON.stringify({ status: v }),
				),
			);
			t.diagnostic("preflight: " + JSON.stringify(status));
		} finally {
			pipe.close();
		}
	}
});
it("signed permission broker: no direct connection, native PID, injected decision, invalid reason or unregistered target", async () => {
	const inventory = permissionPilot();
	const slot = inventory.entries[0].slot;
	for (const frame of [
		{ op: "connect", slot },
		{ op: "authorize", slot, reason: "x", approve: "true" },
		{ op: "authorize", slot, reason: "x", pid: "42" },
		{ op: "authorize", slot, reason: "bad\ntext" },
		{ op: "authorize", slot: randomUUID().toUpperCase(), reason: "x" },
	]) {
		const pipe = inventory.relay();
		try {
			assert.deepEqual(await pipe.send(frame as never), {
				status: "outOfScope",
			});
		} finally {
			pipe.close();
		}
	}
});
it("the new native host cannot be provisioned with a mock approver", async () => {
	const dir = mkdtempSync(join(tmpdir(), "permission-only-")),
		desk = new Desk(dir);
	try {
		const inventory = permissionPilot();
		assert.throws(
			() => inventory.register(desk, async () => ({ status: "granted" })),
			/mandatory/,
		);
		inventory.register(desk);
		desk.begin("one", "r");
		const r = await desk.invoke("one", "r", {
			op: "native",
			request: { op: "candidates" },
		});
		assert.equal(r.candidates?.length, 2);
		for (const item of r.candidates!)
			assert.deepEqual(Object.keys(item).sort(), ["candidate", "name"]);
		assert.equal(desk.view("one").allowed, false);
	} finally {
		desk.dispose();
		rmSync(dir, { recursive: true, force: true });
	}
});
