// Runtime.swift takes a snapshot of the app's payload under <SHA256(MANIFEST)>/.
// Never search the current .app, another runtime, PATH, or user-writable browser caches from that snapshot.
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export function embeddedPath(node: string) {
	const root = resolve(dirname(node), "../..");
	const folder = join(root, "chromium");
	const binary = join(folder, "chrome-headless-shell");
	try {
		if (
			node !== join(root, "node/bin/node") ||
			!/^[0-9a-f]{64}$/.test(basename(root)) ||
			!lstatSync(folder).isDirectory() ||
			!lstatSync(binary).isFile()
		)
			return undefined;
		accessSync(binary, constants.X_OK);
		return binary;
	} catch {
		return undefined;
	}
}

/** Validate the signed payload's entire engine subtree before passing a real profile to a cold process. */
export async function verifyEmbedded(binary: string) {
	const folder = dirname(binary);
	const root = dirname(folder);
	const manifest = await readFile(join(root, "MANIFEST"));
	if (createHash("sha256").update(manifest).digest("hex") !== basename(root))
		throw Error("browser: runtime manifest changed");
	const entries = new Map<string, string>();
	for (const line of manifest.toString("utf8").split("\n")) {
		const match = /^([a-f0-9]{64}) (\d+) chromium\/(.+)$/.exec(line);
		if (match?.[3] && match[1]) entries.set(match[3], match[1]);
	}
	if (!entries.has("chrome-headless-shell"))
		throw Error("browser: no bundled engine");
	const folders = [""];
	for (const sub of folders) {
		for (const item of await readdir(join(folder, sub), {
			withFileTypes: true,
		})) {
			const name = join(sub, item.name);
			if (item.isDirectory()) {
				folders.push(name);
				continue;
			}
			if (!item.isFile() || !entries.has(name))
				throw Error("browser: unexpected engine file");
			const hash = createHash("sha256");
			const file = await open(
				join(folder, name),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				for await (const chunk of file.createReadStream({ autoClose: false }))
					hash.update(chunk);
			} finally {
				await file.close();
			}
			if (hash.digest("hex") !== entries.get(name))
				throw Error("browser: corrupt engine file");
			entries.delete(name);
		}
	}
	if (entries.size) throw Error("browser: incomplete engine");
}
