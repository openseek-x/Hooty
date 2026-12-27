import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { WorkspaceChanges } from "@earendil-works/pi-roam/v1/server";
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
import { scopeOf } from "../host/desk.ts";
import { computer } from "../plugin.ts";

it("archive ends the old computer run and a delayed restore preserves the new one", async (t) => {
	const server = await testServer({ plugins: [plugin] }, context);
	t.after(() => server.close(context));
	install(server.dataDir);
	const user = await owner(server, context);
	const desk = (await server.host.registry(runtime, context)).value;
	assert.ok(desk);
	await server.host.root(async (ctx) => {
		const store = await thingsStore(server.host, ctx);
		const workspace = await store.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: store.pi,
				name: "Quick restore",
				input: {},
				by: { kind: "person", person: user.person },
			},
			ctx,
		);
		const scope = scopeOf(workspace, "1");
		assert.equal(desk.owner(scope, { op: "enable" }), "ok");
		assert.ok(desk.begin(scope, "old"));
		const archive = (archived: boolean) =>
			store.setArchived({ parent: store.pi, workspace, archived }, ctx);
		// makeWorkspace returns before the session's post-commit hook has settled.
		for (let i = 0; ; i++) {
			try {
				await archive(true);
				break;
			} catch (error) {
				if (
					i === 200 ||
					!(error instanceof Error) ||
					!error.message.includes("still being made")
				)
					throw error;
				await delay(10);
			}
		}
		assert.equal(desk.view(scope).running, false);
		await archive(false);
		assert.ok(desk.begin(scope, "new"));
		const handler = (
			await server.host.registry(WorkspaceChanges, ctx)
		).value.get(computer.name)?.value;
		assert.ok(handler);
		await handler.changed(
			{
				change: "restored",
				top: workspace,
				workspaces: [{ workspace, kind: SessionWorkspace.name }],
			},
			ctx,
		);
		assert.equal(desk.view(scope).running, true);
		assert.equal(
			(await desk.invoke(scope, "old", { op: "status" })).status,
			"stopped",
		);
	}, context);
});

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
