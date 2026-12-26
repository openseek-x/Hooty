import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import { registration, witness } from "../host/desktop.ts";

it("desktop registration is a closed structure, never an arbitrary executable, token, PID or approval", () => {
	const row = {
		application: "/Applications/Example.app",
		id: "com.hooty.app.dev",
		slot: randomUUID().toUpperCase(),
		pid: "78",
		team: "A123456789",
		hash: "a".repeat(40),
	};
	assert.ok(registration(row));
	for (const extra of [
		{ approval: true },
		{ path: "/bin/true" },
		{ slot: "tag" },
		{ pid: "1" },
		{ id: "com.fake.app" },
		{ team: '" or true' },
		{ hash: "f".repeat(39) },
		{ application: "/tmp/../Bad.app" },
		{ application: "Relative.app" },
		{ application: "/x\n.app" },
	])
		assert.equal(registration({ ...row, ...extra }), false);
});
it("a closed witness cannot produce any connection; its disappearance revokes authority exactly once", async () => {
	const socket = new Socket();
	let revoked = 0;
	const transport = witness(socket, () => revoked++);
	await assert.rejects(transport.open());
	transport.dispose();
	assert.equal(revoked, 1);
	assert.throws(transport.verify);
});
