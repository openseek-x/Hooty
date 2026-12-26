import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	person,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import * as contracts from "../contract.ts";
import { WorkerDesk } from "../contract.ts";
import { readFileSync } from "node:fs";
import { plugin, install } from "./setup.ts";
import { runtime } from "../host/runtime.ts";

it("private instance: no web approval endpoint, no person can invoke worker tools, sharing revokes access", async () => {
	const server = await testServer({ plugins: [plugin] }, context);
	try {
		install(server.dataDir);
		const user = await owner(server, context);
		const session = await server.host.root(async (ctx) => {
			const store = await thingsStore(server.host, ctx);
			return (await store.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					workspace: store.pi,
					name: "Admission test",
					input: {},
					by: { kind: "person", person: user.person },
				},
				ctx,
			)) as SessionId;
		}, context);
		const who = await server.client(user, context);
		assert.equal("OwnerPanel" in contracts || "LocalDoor" in contracts, false);
		await assert.rejects(
			who.get(WorkerDesk, { session, worker: randomUUID() }, context),
			/private local owner/,
		);
		const desk = (await server.host.registry(runtime, context)).value;
		assert.ok(desk);
		assert.equal(desk.owner("test", { op: "enable" }), "ok");
		const guest = await person(
			server,
			{ name: "Test guest", in: [session] },
			context,
		);
		const guestClient = await server.client(guest, context);
		await assert.rejects(
			guestClient.get(WorkerDesk, { session, worker: randomUUID() }, context),
			/private local owner/,
		);
		const again = await server.client(user, context);
		await assert.rejects(
			again.get(WorkerDesk, { session, worker: randomUUID() }, context),
			/private local owner/,
		);
		assert.equal(desk.view("test").allowed, false);
	} finally {
		await server.close(context);
	}
});

it("computer plugin never contributes a transcript card, side pane or web authorization command", () => {
	const read = (file: string) =>
		readFileSync(new URL("../" + file, import.meta.url), "utf8");
	assert.deepEqual([...contracts.verbs], ["native", "status", "request_user"]);
	assert.doesNotMatch(
		read("contract.ts"),
		/request_access|decide_native|OwnerPanel|LocalDoor/,
	);
	assert.doesNotMatch(
		read("web.tsx"),
		/toolCard|SessionParts|sidePart|useCommand|我来接管|停止/,
	);
	assert.doesNotMatch(read("worker.ts"), /Shows|showPart|decide_native/);
	assert.doesNotMatch(
		read("server.ts"),
		/OwnerPanel|LocalDoor|decide_native|signIns|\.owner\(/,
	);
});
