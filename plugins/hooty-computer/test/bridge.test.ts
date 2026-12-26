import { it } from "node:test";
import assert from "node:assert/strict";
import { Bridge } from "../host/bridge.ts";
import { temporary } from "./setup.ts";
const start = { op: "start", target: "draft-b", text: "", count: 0 } as const;
it("private AppKit process: exact text, stale snapshots, no global targets", async (t) => {
	const bridge = new Bridge(temporary(t));
	t.after(() => bridge.close());
	assert.equal(
		(await bridge.send({ ...start, target: "other" as never })).status,
		"outOfScope",
	);
	assert.equal((await bridge.send(start)).status, "ready");
	const { id } = await bridge.send({ op: "observe" });
	assert.ok(id);
	assert.equal(
		(await bridge.send({ op: "unknown" as never, id, text: "blocked" })).status,
		"unsupported",
	);
	const text = "  草稿🦉\n字母 e\u0301\t 空格  ";
	assert.deepEqual(await bridge.send({ op: "replace", id, text }), {
		status: "verified",
		text,
		count: 0,
	});
	assert.equal(
		(await bridge.send({ op: "replace", id, text: "oops" })).status,
		"stale",
	);
	const read = await bridge.send({ op: "observe" });
	assert.equal(read.text, text);
	const review = await bridge.send({ op: "review", id: read.id! });
	assert.equal(review.text, text);
	const confirm = { op: "decide", approve: true, id: review.id! } as const;
	assert.deepEqual(await bridge.send(confirm), {
		status: "verified",
		text,
		count: 1,
	});
	assert.equal((await bridge.send(confirm)).status, "confirmationExpired");
});
it("timeout terminates the transport with no implicit retry", async (t) => {
	const bridge = new Bridge(temporary(t), 1);
	t.after(() => bridge.close());
	await assert.rejects(bridge.send(start), /connection_lost/);
	await assert.rejects(bridge.send(start), /not_ready/);
});
it("native preflight cannot upgrade a CLI process into a trusted Mac host or read any window", async (t) => {
	const bridge = new Bridge(temporary(t));
	t.after(() => bridge.close());
	const reply = await bridge.send({ op: "preflight" });
	assert.ok(
		["nativeHostRequired", "missingSystemPermission"].includes(reply.status),
	);
	assert.deepEqual(Object.keys(reply), ["status"]);
	assert.deepEqual(await bridge.send({ op: "observe" }), { status: "stopped" });
});
