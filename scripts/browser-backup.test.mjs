// Integration test only. A throwaway server backs up to a throwaway folder, not the user's account or cloud.
// Keep this here instead of in the distributed plugin: it exercises the upstream backup plugin's own contract.

import assert from "node:assert/strict";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { FileSyncStateStore, pullSession } from "@earendil-works/chord/sync";
import {
	BACKGROUND_CONTEXT as ctx,
	sqliteBackend,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	FileSystemSyncRemote,
	NodeExecutionEnv,
	OneThing,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { BackupKind } from "../apps/roam/plugins/backup/contract.ts";

import {
	BrowserHost,
	liveHost,
	RunningBrowsersRegistry,
} from "../plugins/hooty-browser/host/browser-host.ts";
import { namedFolder } from "../plugins/hooty-browser/host/environments.ts";

async function oneOf(server, kind) {
	const one = await server.host.get(OneThing, { kind }, ctx);
	try {
		return await until(
			one.thing,
			(id) => id !== "",
			within("backup identity", ctx),
		);
	} finally {
		one.release();
	}
}

it("folder backup pulls the real server store into empty storage without its named profile or local library", async (t) => {
	const root = await realpath(
		await mkdtemp(join(tmpdir(), "browser-07-folder-")),
	);
	t.after(() => rm(root, { recursive: true, force: true }));
	const server = await testServer(
		{ plugins: [join(process.cwd(), "plugins/hooty-browser")] },
		ctx,
	);
	t.after(() => server.close(ctx));
	const user = await owner(server, ctx);
	const host = liveHost(
		await until(
			await server.host.registry(RunningBrowsersRegistry, ctx),
			(v) => v.kind === "live",
			within("host", ctx),
		),
	);
	const tag = "QA_NAMED_PROFILE_07";
	const id = host.saveEnvironment(user.person, tag);
	const key = host.library.scope(user.person, id);
	host.library.save(
		key,
		"bookmarks",
		"https://example.org/browser-bookmark-07",
		tag,
	);
	const folder = await namedFolder(server.dataDir, id);
	await mkdir(join(folder, "profile"));
	await writeFile(join(folder, "profile", "marker"), tag);
	const target = join(root, "target");
	await mkdir(target);
	const client = await server.client(user, ctx);
	const pi = await (await server.host.get(Things, {}, ctx)).pi({}, ctx);
	const ref = await client.get(
		BackupKind.contract,
		{ workspace: pi, thing: await oneOf(server, BackupKind.name) },
		ctx,
	);
	const backup = withTicks(ref, "manage");
	assert.ok(backup);
	await backup.setTarget(
		{
			type: "folder",
			settings: { machine: await oneOf(server, ThisDevice.name), path: target },
		},
		ctx,
	);
	await backup.setEnabled(true, ctx);
	let name, head;
	for (let i = 0; i < 125 && !head; i++) {
		await delay(200);
		name = (await readdir(target)).find(
			(n) => n.startsWith("server-") && !n.includes("."),
		);
		if (name) {
			const meta = await readFile(
				join(target, name, "head.json"),
				"utf8",
			).catch(() => null);
			if (meta) head = JSON.parse(meta).head;
		}
	}
	assert.ok(head > 0);
	const files = new NodeExecutionEnv({ cwd: root });
	const dest = join(root, "restored");
	await mkdir(dest);
	const dbfile = join(dest, "restored.sqlite");
	const restored = await pullSession({
		sessionId: name,
		store: new FileSystemSyncRemote(files, target),
		local: {
			kind: "empty",
			backend: sqliteBackend(await openNodeSqliteDatabase(dbfile)),
		},
		state: new FileSyncStateStore(files, join(root, "restore-state")),
		context: ctx,
	});
	try {
		assert.equal(restored.store.lastSeq, head);
	} finally {
		await restored.store.close(ctx);
	}
	const bytes = await readFile(dbfile);
	assert.ok(bytes.length > 0);
	for (const data of [tag, id, "browser-bookmark-07"])
		assert.ok(!bytes.includes(data));
	const filesInBackup = await readdir(target, { recursive: true });
	for (const path of filesInBackup)
		assert.ok(
			!path.includes("library.sqlite") &&
				!path.includes(id) &&
				!path.includes("marker"),
		);
	const clean = new BrowserHost(dest, { set() {} });
	try {
		assert.deepEqual(clean.environments("s", user.person), []);
		assert.equal(clean.library.count(key, "bookmarks"), 0);
	} finally {
		await clean.dispose();
	}
	assert.equal(host.library.count(key, "bookmarks"), 1);
	assert.equal(await readFile(join(folder, "profile", "marker"), "utf8"), tag);
	await client.close(ctx);
});
