// People reach prompt files through their live machine admission. Discovery and the place's folders are checked per call.

import {
	allow,
	appendedPath,
	type Context,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	lastName,
	type PiRoamPrincipal,
	PLACED_PATH_PATTERN,
	parentPath,
	pathBelow,
	pathParts,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, FileError } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { foldersNow, inFolders, PlaceFoldersOf } from "@earendil-works/pi-roam/v1/server/files";
import { foundFiles } from "./agents-files-found.ts";
import { HOME_FOLDER } from "./listed-location.ts";
import { admitByMachineRule, insideOn } from "./location-lists.ts";
import { answered, present, type Where } from "./machine-paths.ts";
import { createFolder, newFile, promptText } from "./new-prompt-file.ts";
import { NAMES } from "./project-context.ts";
import { PromptFiles } from "./prompt-files.ts";
import { excluded, listSkillFiles } from "./skill-contents.ts";
import { skillAtPath } from "./skills-found.ts";
import { unpickable } from "./template-file.ts";
import { templateAtPath } from "./templates-found.ts";

const PLACED = new RegExp(PLACED_PATH_PATTERN);
const TEXT_BYTES = 131072;

/** The machine and scope of one call. Only Read has a list of folders to stay in. */
type At = Where & { readonly host: MachineHost; readonly folders: readonly string[] | undefined };

/** Serves the file operations beside the three read-only lists. */
export function servePromptFiles(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		PromptFiles,
		({ workspace, machine, folder }, _principal, { kind, within, canWrite }, self) => {
			const keep = self.registry(MachineConnections);
			const place = within === "place" ? self.get(PlaceFoldersOf, { workspace, machine }) : undefined;

			async function onMachine<T>(action: "read" | "write", ctx: Context, run: (at: At) => Promise<T>): Promise<T> {
				if (action === "write" && !canWrite) throw forbidden("prompt: changing files needs Use on the machine");
				const at = await keep.value.reach(machine, kind, ctx);
				if (at === undefined) throw invalid("args", "prompt: the machine can't be reached");
				if (folder !== HOME_FOLDER && pathParts(folder)?.rules.system !== at.platform) throw outside();
				const folders = place === undefined ? undefined : await foldersNow(place, ctx);
				if (folders !== undefined && !(await insideOn(at, folder, folders, ctx))) throw outside();
				try {
					return await run({ host: at, env: at.env, home: at.home, folder: folder || at.home, folders });
				} catch (error) {
					if (!(error instanceof FileError)) throw error;
					ctx.abortSignal?.throwIfAborted();
					throw invalid("args", `prompt: file operation failed (${error.code})`);
				}
			}

			/** The caller must choose a working folder explicitly for project files. */
			function base(at: At, source: "user" | "project"): string {
				if (source === "user") return at.home;
				if (folder === HOME_FOLDER) throw invalid("args", "prompt: project files need a working folder");
				return folder;
			}

			return {
				canWrite: constant(canWrite),
				listSkillFiles: ({ skillPath }, ctx) =>
					onMachine("read", ctx, async (at) => {
						const { doc } = await exactSkill(at, skillPath, ctx);
						return { rootDir: parentPath(skillPath)!, files: await listSkillFiles(at.env, doc, ctx) };
					}),
				readFile: ({ path }, ctx) => onMachine("read", ctx, (at) => readFile(at, path, ctx)),
				createSkill: ({ source, slug, name, description, body }, ctx) =>
					onMachine("write", ctx, async (at) => {
						const root = await createFolder(at.env, base(at, source), source, "skills", ctx);
						const dir = appendedPath(root, slug)!;
						// A non-recursive mkdir claims the entire skill, including an otherwise empty directory.
						const made = await at.env.createDir(dir, { recursive: false }, ctx);
						if (!made.ok && answered(await at.env.exists(dir, ctx)))
							throw invalid("args", "prompt: skill already exists");
						answered(made);
						const path = appendedPath(dir, "SKILL.md")!;
						await newFile(at.host, kind, path, promptText({ name, description }, body), ctx);
						return { path, dir };
					}),
				deleteSkill: ({ path }, ctx) =>
					onMachine("write", ctx, async (at) => {
						const { root, doc } = await exactSkill(at, path, ctx);
						const target = doc.folder?.real ?? path;
						if (!pathBelow(root, target)?.length || present(await at.env.canonicalPath(target, ctx)) !== target)
							throw outside();
						answered(await at.env.remove(target, { recursive: doc.folder !== undefined }, ctx));
						return null;
					}),
				createTemplate: ({ source, name, description, argumentHint, body }, ctx) =>
					onMachine("write", ctx, async (at) => {
						if (unpickable(name) !== undefined) throw invalid("args", "prompt: template name is unavailable");
						const root = await createFolder(at.env, base(at, source), source, "prompts", ctx);
						const path = appendedPath(root, `${name}.md`)!;
						const text = promptText({ description, "argument-hint": argumentHint }, body);
						await newFile(at.host, kind, path, text, ctx);
						return { path };
					}),
				deleteTemplate: ({ path }, ctx) =>
					onMachine("write", ctx, async (at) => {
						if ((await checkedPath(at, path, ctx)) !== path || !(await templateAtPath(at, path, ctx)))
							throw outside();
						answered(await at.env.remove(path, {}, ctx));
						return null;
					}),
			};
		},
		{
			admit: (params, principal, self) => {
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "person") return constant(deny("prompt: prompt file management is for people"));
				return self.derive([admitByMachineRule(params, caller, self)], ([decision]) => {
					if (decision.kind === "deny") return deny(`prompt: ${decision.reason}`, decision.message);
					const { kind, within } = decision.value;
					if (within === "place" && params.folder === HOME_FOLDER)
						return deny("prompt: Read needs a working folder");
					return allow({ kind, within, canWrite: within === "machine" });
				});
			},
		},
	);
}

/** Reject traversal before any path helper or the machine can fold it away. Check both ends of a link for Read. */
async function checkedPath(at: At, path: string, ctx: Context): Promise<string> {
	if (!PLACED.test(path) || pathParts(path)?.rules.system !== at.host.platform) throw outside();
	if (at.folders !== undefined && !inFolders(at.folders, path)) throw outside();
	const real = present(await at.env.canonicalPath(path, ctx));
	if (real === undefined || (at.folders !== undefined && !inFolders(at.folders, real))) throw outside();
	return real;
}

/** A listing or deletion names the actual skill document, never another file in its folder. */
async function exactSkill(at: At, path: string, ctx: Context) {
	if ((await checkedPath(at, path, ctx)) !== path) throw outside();
	const skill = await skillAtPath(at, path, ctx);
	if (skill?.doc.file.path !== path) throw outside();
	return skill;
}

/** Only the selected machine's own global and working-folder files are addressable through its connection. */
async function readable(at: At, path: string, real: string, ctx: Context): Promise<boolean> {
	if (real === path) {
		if (await templateAtPath(at, path, ctx)) return true;
		if (NAMES.includes(lastName(path))) {
			const files = await foundFiles({ server: at.env, machine: at.env, ownMachine: true, folder: at.folder }, ctx);
			if (files.some((file) => file.path === path)) return true;
		}
	}
	const skill = await skillAtPath(at, path, ctx);
	if (skill === undefined) return false;
	const { file, folder } = skill.doc;
	if (file.path === path) return real === path;
	if (folder === undefined) return false;
	const inside = [path, real].every((one) => {
		const parts = pathBelow(folder.real, one);
		return parts !== undefined && parts.length > 0 && !parts.some(excluded);
	});
	return inside && present(await at.env.fileInfo(real, ctx))?.kind === "file";
}

/** Decode only complete UTF-8 characters at the byte boundary. Size and bytes come from the same open file. */
async function readFile(at: At, path: string, ctx: Context) {
	const real = await checkedPath(at, path, ctx);
	if (!(await readable(at, path, real, ctx))) throw outside();
	const reader = answered(await at.env.openBinaryReader(real, { noFollow: true }, ctx));
	try {
		const { size } = answered(await reader.info(ctx));
		const bytes = answered(await reader.read(0, Math.min(size, TEXT_BYTES), ctx));
		const truncated = size > TEXT_BYTES;
		return { path, content: new TextDecoder().decode(bytes, { stream: truncated }), truncated, size };
	} finally {
		await reader.close(ctx);
	}
}

/** Unknown and out-of-scope paths give the same answer. */
function outside() {
	return forbidden("prompt: file is outside the prompt files at this location");
}
