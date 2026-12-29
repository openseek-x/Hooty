// Runtime.swift takes a snapshot of the app's payload under <SHA256(MANIFEST)>/.
// Never search the current .app, another runtime, PATH, or user-writable browser caches from that snapshot.
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import { windowsManifest } from "./embedded.ts";

const windows = windowsManifest !== undefined;
const program = windows ? "chrome-headless-shell.exe" : "chrome-headless-shell";

export function embeddedPath(node: string) {
	const root = windows ? dirname(node) : resolve(dirname(node), "../..");
	const folder = join(root, "chromium");
	const binary = join(folder, program);
	try {
		if (
			windows
				? basename(node).toLowerCase() !== "node.exe"
				: node !== join(root, "node/bin/node") ||
					!/^[0-9a-f]{64}$/.test(basename(root))
		)
			return undefined;
		if (!lstatSync(folder).isDirectory() || !lstatSync(binary).isFile())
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
	const manifest = windowsManifest ?? (await readFile(join(root, "MANIFEST")));
	if (
		!windows &&
		createHash("sha256").update(manifest).digest("hex") !== basename(root)
	)
		throw Error("browser: runtime manifest changed");
	const entries = new Map<string, string>();
	for (const line of manifest.toString().split("\n")) {
		const match = /^([a-f0-9]{64}) (\d+) chromium\/(.+)$/.exec(line);
		if (match?.[3] && match[1]) entries.set(match[3], match[1]);
	}
	if (!entries.has(program)) throw Error("browser: no bundled engine");
	const folders = [""];
	for (const sub of folders) {
		for (const item of await readdir(join(folder, sub), {
			withFileTypes: true,
		})) {
			// 清单中的路径跨平台固定为正斜杠，访问磁盘时再使用系统路径。
			const name = posix.join(sub, item.name);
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
