// The mcp plugin's store (`store.ts`): a make gives a server a life of its own (not the initial document's
// `LEGACY_LIFE`), and a stdio server's folder is stored in either system's spelling (a Windows one too). Its live
// transport changes are tested with device policy (`policy.test.ts`).

import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Host,
	method,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { RUNTIME, THINGS } from "../../../test/things/world.ts";
import { McpAccounts } from "../contract.server.ts";
import { McpServerKind } from "../contract.ts";
import { mcpPlugin } from "../plugin.ts";
import { LEGACY_LIFE, McpStore, StoredV1, serveStore } from "../store.ts";

let path: string;

beforeEach(async () => {
	path = join(await mkdtemp(join(tmpdir(), "pi-roam-mcp-store-")), "store.db");
});

afterEach(() => rm(join(path, ".."), { recursive: true, force: true }));

describe("a server's document", () => {
	it("upgrades retain unassigned credentials without delegating them and a backup opens under the old contract", async () => {
		const server = ids.thing("old", McpServerKind);
		const old = {
			transport: { kind: "http" as const, url: "https://example.invalid/" },
			source: "",
			alias: "old",
			token: "fixture",
			retired: [] as string[],
			life: LEGACY_LIFE,
		};
		const docs = mcpPlugin.document("servers", {
			version: 1,
			schema: StoredV1,
			persist: true,
			keyed: true,
			initial: () => ({ ...old, alias: "" }),
			checkpointWhen: () => true,
		});
		const previous = mcpPlugin.local("store", {
			version: 1,
			params: {},
			members: { seed: method(), read: method(undefined, StoredV1) },
		});
		const previousFacet = defineFacet((h) =>
			h.serve(previous, (_params, self) => {
				const records = self.document(docs);
				return {
					read: async (ctx) => (await records.get(server, ctx))!,
					seed: (ctx) =>
						self.tx(async (tx) => {
							Object.assign(await tx.draft(records, server), old);
							return null;
						}, ctx),
				};
			}),
		);
		await on(async (host) => {
			await host.root(async (ctx) => (await ctx.get(previous, {})).seed(ctx), context);
		}, previousFacet);
		const backup = join(path, "..", "backup.db");
		await copyFile(path, backup);
		await on(async (host) => {
			const store = await host.get(McpStore, {}, context);
			assert.deepEqual(await store.servers.get(server, context), old);
			const accounts = await host.get(McpAccounts, {}, context);
			assert.equal(await accounts.match({ server, person: ids.person("admin") }, context), "denied");
			await store.setAlias({ server, alias: "changed" }, context);
			assert.equal((await store.servers.get(server, context))?.alias, "changed");
		});
		const restored = join(path, "..", "restore.db");
		await copyFile(backup, restored);
		await on(
			async (host) => {
				const original = await host.get(previous, {}, context);
				assert.deepEqual(await original.read(context), old);
			},
			previousFacet,
			restored,
		);
	});

	it("gets a life of its own at its make, and keeps a Windows folder as written", async () => {
		await on(async (host) => {
			const store = await host.get(McpStore, {}, context);
			const server = ids.thing("windows", McpServerKind);
			const transport = {
				kind: "stdio" as const,
				command: "npx",
				args: ["-y", "x"],
				folder: ids.folder("C:\\Users\\anna"),
			};
			await store.make({ server, transport, source: "" }, context);
			const stored = await store.servers.get(server, context);
			assert.deepEqual(stored?.transport, transport);
			assert.ok(stored !== undefined && stored.life !== LEGACY_LIFE, "a make's own life");
		});
	});
});

/** A host on the store file at `path` with the store served, for `work`; closed after it. */
async function on(
	work: (host: Host<PiRoamPrincipal>) => Promise<void>,
	facet = defineFacet((h) => serveStore(h)),
	filename = path,
): Promise<void> {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(filename)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		// The runtime's config files: `McpStore` fences its keeper's writes by this Pi's mcp.json.
		// The things layer: the store holds the things whose facts it settles.

		await host.load([RUNTIME, THINGS, { name: mcpPlugin.name, facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}
