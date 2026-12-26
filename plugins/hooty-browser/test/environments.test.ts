import assert from "node:assert/strict";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { eraseEnvironment, namedFolder } from "../host/environments.ts";
import { BrowserLibrary } from "../host/library.ts";
import { lockProfile } from "../host/storage.ts";

it("scopes names and preferences by owner and data root and leaves no orphaned visits after expiry or removal", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "hooty-env-library-"));
	let now = Date.now(),
		lib = new BrowserLibrary(root, () => now);
	const other = new BrowserLibrary(join(root, "machine-two"));
	t.after(async () => {
		lib.close();
		other.close();
		await rm(root, { recursive: true, force: true });
	});
	const env = lib.saveEnvironment("owner", "   Research    Lab  ");
	assert.equal(lib.requireEnvironment("owner", env), "Research Lab");
	for (const name of [
		"   ",
		"a\\b",
		"a/b",
		"a\u202eb",
		"x".repeat(33),
		"RESEARCH LAB",
		"个人环境",
		"Temporary",
	])
		assert.throws(() => lib.saveEnvironment("owner", name));
	for (let i = 1; i < 12; i++) lib.saveEnvironment("owner", String(i));
	assert.throws(() => lib.saveEnvironment("owner", "Thirteenth"));
	assert.equal(lib.saveEnvironment("owner", "Updated", env), env);
	const second = lib.saveEnvironment("guest", "Updated");
	assert.notEqual(second, env);
	assert.throws(() => lib.scope("guest", env));
	assert.throws(() => lib.dropEnvironment("guest", env));
	assert.deepEqual(other.environments("owner"), []);
	assert.throws(() => other.scope("owner", env));
	const scope = lib.scope("owner", env);
	let changed = 0;
	lib.watch("owner", () => {
		changed++;
	});
	lib.save(scope, "history", "https://example.org/", "Owner");
	lib.setRemember(scope, false);
	lib.setRemember(lib.scope("guest", second), false);
	assert.equal(changed, 2);
	assert.equal(lib.remember("owner"), true);
	lib.close();
	now += 31 * 86400000;
	lib = new BrowserLibrary(root, () => now);
	assert.equal(lib.count(scope, "history"), 0);
	assert.equal(lib.remember(scope), false);
	lib.dropEnvironment("owner", env);
	assert.equal(lib.remember(scope), true);
	assert.equal(lib.remember(lib.scope("guest", second)), false);
});

it("does not erase a busy named directory, follow a linked profile or accept a display name as a path", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "hooty-env-lock-"));
	const lib = new BrowserLibrary(root);
	t.after(async () => {
		lib.close();
		await rm(root, { recursive: true, force: true });
	});
	const id = lib.saveEnvironment("owner", "Safe");
	const folder = await namedFolder(root, id);
	const sibling = join(root, "sibling");
	await mkdir(sibling);
	await writeFile(join(sibling, "keep"), "kept");
	const erase = () =>
		eraseEnvironment(root, id, () => lib.dropEnvironment("owner", id));
	await assert.rejects(namedFolder(root, "../sibling"));
	const release = lockProfile(folder);
	try {
		await assert.rejects(erase());
	} finally {
		release();
	}
	const link = join(folder, "profile");
	await symlink(
		sibling,
		link,
		process.platform === "win32" ? "junction" : "dir",
	);
	await assert.rejects(erase());
	assert.equal(lib.requireEnvironment("owner", id), "Safe");
	await rm(link);
	await erase();
	assert.equal(await readFile(join(sibling, "keep"), "utf8"), "kept");
	assert.deepEqual(await readdir(join(root, "browser", "named")), []);
	assert.deepEqual(lib.environments("owner"), []);
});
