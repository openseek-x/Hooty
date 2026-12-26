import { lstat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { profileDirName } from "./policy.ts";
import { clearTransient, lockProfile } from "./storage.ts";

// A display name never becomes a path. All named directories are UUID-backed, outside the default profile.
export async function namedFolder(dataDir: string, id: string) {
	if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
		throw new Error("browser: invalid profile id");
	const base = join(dataDir, "browser", "named");
	const folder = join(base, profileDirName(id));
	for (const directory of [base, folder]) {
		await mkdir(directory, { recursive: true, mode: 0o700 });
		if (!(await lstat(directory)).isDirectory())
			throw new Error("browser: invalid environment directory");
	}
	for (const node of ["owner.sqlite", "profile", "quarantine", "uploads"]) {
		const stat = await lstat(join(folder, node)).catch((e) => {
			if (e.code !== "ENOENT") throw e;
		});
		if (
			stat &&
			(node === "owner.sqlite"
				? !stat.isFile() || stat.nlink !== 1
				: !stat.isDirectory())
		)
			throw new Error("browser: unsafe environment");
	}
	return folder;
}
export async function eraseEnvironment(
	dataDir: string,
	id: string,
	forget: () => void,
) {
	const folder = await namedFolder(dataDir, id);
	const release = lockProfile(folder);
	try {
		await clearTransient(folder);
		await rm(join(folder, "profile"), {
			recursive: true,
			force: true,
			maxRetries: 3,
		});
		// Keep the catalog entry until the identity data is gone. A busy or failed deletion is retryable.
		forget();
	} finally {
		release();
	}
	await rm(folder, { recursive: true, force: true, maxRetries: 3 });
}
