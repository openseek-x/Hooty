// A folder skill's contents, shared by the live script indicator and a person's on-demand listing.

import { appendedPath, type Context, pathBelow } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { entriesOf, type Listed } from "./machine-paths.ts";
import type { PromptSkillFile } from "./prompt-files.ts";

/** Discovery stops at a skill's document. Keep that listing for the walk below it. */
export type SkillDocument = {
	readonly file: Listed;
	readonly folder?: { readonly real: string; readonly entries: readonly Listed[] };
};

/** Hidden entries and dependencies belong to neither discovery nor a skill's contents. */
export function excluded(name: string): boolean {
	return name.startsWith(".") || name === "node_modules";
}

/** Stops as soon as the first script is found, even in a skill larger than the listing limit. */
export async function hasScripts(env: ExecutionEnv, doc: SkillDocument, ctx: Context): Promise<boolean> {
	for await (const file of contents(env, doc, ctx)) if (file.kind === "script") return true;
	return false;
}

/** The document counts towards the limit and always comes first, even when its name sorts last. */
export async function listSkillFiles(env: ExecutionEnv, doc: SkillDocument, ctx: Context): Promise<PromptSkillFile[]> {
	const { name, path, size } = doc.file;
	const files: PromptSkillFile[] = [{ relativePath: name, fullPath: path, kind: "doc", size }];
	for await (const file of contents(env, doc, ctx)) {
		files.push(file);
		if (files.length === 200) break;
	}
	return files;
}

/** A depth-first walk in relative path order. Follow links only within this skill, never back into an ancestor. */
async function* contents(env: ExecutionEnv, doc: SkillDocument, ctx: Context): AsyncGenerator<PromptSkillFile> {
	if (doc.folder === undefined) return;
	const root = doc.folder.real;
	const ancestors = new Set([root]);
	async function* walk(
		dir: string,
		entries: readonly Listed[],
		names: readonly string[],
	): AsyncGenerator<PromptSkillFile> {
		for (const entry of entries.toSorted(byPath)) {
			if (entry.path === doc.file.path || entry.kind === undefined) continue;
			if (entry.real !== undefined) {
				const below = pathBelow(root, entry.real);
				if (!below?.length || below.some(excluded)) continue;
			}
			const parts = [...names, entry.name];
			if (entry.kind === "directory") {
				const real = entry.real ?? appendedPath(dir, entry.name)!;
				if (ancestors.has(real)) continue;
				ancestors.add(real);
				yield* walk(real, (await entriesOf(env, entry.path, ctx, excluded)) ?? [], parts);
				ancestors.delete(real);
			} else if (entry.kind === "file") {
				const file = { relativePath: parts.join("/"), fullPath: entry.path, size: entry.size };
				const ext = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|rb|pl)$/i.exec(entry.name)?.[1]?.toLowerCase();
				if (ext === undefined && !(parts.length > 1 && parts[0] === "scripts"))
					yield { ...file, kind: "reference" };
				else {
					const runtime = ext === undefined ? undefined : RUNTIMES.get(ext);
					yield { ...file, kind: "script", ...(runtime === undefined ? {} : { runtime }) };
				}
			}
		}
	}
	yield* walk(root, doc.folder.entries, []);
}

/** A folder sorts with the slash after its name, so `a.md` comes before `a/b`. */
function byPath(a: Listed, b: Listed): number {
	const left = a.kind === "directory" ? `${a.name}/` : a.name;
	const right = b.kind === "directory" ? `${b.name}/` : b.name;
	return left < right ? -1 : left > right ? 1 : 0;
}

const RUNTIMES = new Map([
	["py", "python3"],
	["js", "node"],
	["mjs", "node"],
	["cjs", "node"],
	["ts", "node"],
	["sh", "bash"],
	["bash", "bash"],
	["zsh", "bash"],
]);
