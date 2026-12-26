import { it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appReply } from "../host/bridge.ts";
import { Desk, scopeOf } from "../host/desk.ts";
import { temporary } from "./setup.ts";

it("isolated app replies: only a blank editor can issue a snapshot; no leaked metadata or credentials", () => {
	const id = randomUUID();
	for (const reply of [
		{ status: "observed", text: "", id },
		{ status: "observed", text: "合成文字" },
		{ status: "verified", text: "已验证" },
		{ status: "launchable" },
	])
		assert.ok(appReply(reply));
	for (const reply of [
		{ status: "unrecognized" },
		{ status: "started" },
		{ status: "captured" },
		{ status: "detected", pid: 123 },
		{ status: "observed", text: "" },
		{ status: "observed", text: "", id: "-".repeat(36) },
		{ status: "observed", text: "有内容", id },
		{ status: "verified", text: "", id },
		{ status: "stale", text: "不应返回" },
		{ status: "detected", id },
		{ status: "detected", windows: [] },
		{ status: "verified", text: "🦉".repeat(257) },
	])
		assert.ok(!appReply(reply));
});
it("draft grant never authorizes discovery, launch or editor operations", async (t) => {
	const desk = new Desk(temporary(t));
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "test");
	desk.begin(scope, "first");
	desk.owner(scope, { op: "enable" });
	assert.equal(
		desk.owner(scope, { op: "grant_app", app: "boop-lab" }),
		"unsupported",
	);
	for (const op of ["discover", "launch", "editor"] as const)
		assert.equal(
			(await desk.invoke(scope, "first", { op, app: "boop-lab" })).status,
			"unsupported",
		);
});
