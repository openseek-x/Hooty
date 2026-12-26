import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// The same kernel-released transaction lock is used during startup, cleanup and deletion. No PID files, no
// deciding a slow browser is dead. Locks live outside the profiles so reset never removes its own lock.
export function lockProfile(folder: string) {
	const db = new DatabaseSync(join(folder, "owner.sqlite"));
	try {
		db.exec("BEGIN EXCLUSIVE");
	} catch {
		db.close();
		throw new Error("browser: profile already in use");
	}
	return () => db.close();
}

export async function bytesIn(dir: string): Promise<number> {
	let bytes = 0;
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) bytes += await bytesIn(path);
		if (entry.isFile())
			bytes += (await lstat(path).catch(() => undefined))?.size ?? 0;
	}
	return bytes;
}

// Never recurse through a symlink. Only profiles created by this plugin have this layout. A previous process
// may still be winding down, so wait for a grace period and leave a held lock or an unknown directory alone.
export async function reapTasks(dataDir: string, now = Date.now()) {
	const tasks = join(dataDir, "browser", "tasks");
	for (const item of await readdir(tasks, { withFileTypes: true }).catch(
		() => [],
	)) {
		if (
			!item.isDirectory() ||
			!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(item.name)
		)
			continue;
		const folder = join(tasks, item.name);
		const stat = await lstat(folder).catch(() => undefined);
		if (!stat?.isDirectory() || stat.mtimeMs > now - 3600_000) continue;
		let unlock: (() => void) | undefined;
		try {
			unlock = lockProfile(folder);
			// Temporary UUIDs are unique and never opened a second time.
			unlock();
			unlock = undefined;
			await rm(folder, { recursive: true, force: true });
		} catch {
			/* A live profile or a transient filesystem failure: skip. */
		} finally {
			unlock?.();
		}
	}
}

export async function clearTransient(folder: string) {
	for (const name of ["quarantine", "uploads"])
		await rm(join(folder, name), { recursive: true, force: true });
}
