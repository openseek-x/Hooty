// Creating prompt files on the selected machine without replacing an existing entry.

import { writeFile } from "node:fs/promises";
import {
	appendedPath,
	BACKGROUND_CONTEXT,
	type Context,
	forbidden,
	invalid,
	type KindName,
	parentPath,
	reportError,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { answered, present } from "./machine-paths.ts";

/** JSON double quotes are YAML double quotes and match the escapes read by `frontmatterOf`. */
export function promptText(fields: Readonly<Record<string, string | undefined>>, body: string): string {
	const lines = ["---"];
	for (const [key, value] of Object.entries(fields)) {
		if (value === undefined) continue;
		const quoted = JSON.stringify(value).replace(
			/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
			(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
		);
		lines.push(`${key}: ${quoted}`);
	}
	return [...lines, "---", "", body.trim(), ""].join("\n");
}

/** Check each component before creating anything below it, including when the skills or prompts root is a link. */
export async function createFolder(
	env: ExecutionEnv,
	base: string,
	source: "user" | "project",
	folder: "skills" | "prompts",
	ctx: Context,
): Promise<string> {
	let dir = base;
	await ownFolder(env, dir, ctx);
	for (const name of source === "user" ? [".config", "hooty", folder] : [".pi", folder]) {
		dir = appendedPath(dir, name)!;
		answered(await env.createDir(dir, { recursive: true }, ctx));
		await ownFolder(env, dir, ctx);
	}
	return dir;
}

async function ownFolder(env: ExecutionEnv, dir: string, ctx: Context): Promise<void> {
	if (present(await env.canonicalPath(dir, ctx)) !== dir) throw forbidden("prompt: expected a placed directory");
}

/** ExecutionEnv.writeFile replaces an existing file, so claim the final name with an exclusive operation. */
export async function newFile(
	host: MachineHost,
	kind: KindName,
	path: string,
	text: string,
	ctx: Context,
): Promise<void> {
	const { env } = host;
	const dir = parentPath(path)!;
	await ownFolder(env, dir, ctx);
	if (kind === ThisDevice.name) {
		try {
			await writeFile(path, text, { flag: "wx", signal: ctx.abortSignal });
		} catch (error) {
			ctx.abortSignal?.throwIfAborted();
			if (error instanceof Error && "code" in error && error.code === "EEXIST") throw exists();
			throw invalid("args", "prompt: couldn't create the file");
		}
		return;
	}

	// The remote filesystem lacks exclusive writes. Publish a sibling with link(1) or Windows' no-replace move.
	// Only the fixed command is code. Paths travel as arguments or environment values, and the text stays in the file.
	const staged = appendedPath(dir, `.prompt-${uuidv7()}`)!;
	try {
		answered(await env.writeFile(staged, text, ctx));
		const command =
			host.platform === "posix"
				? ["link", staged, path]
				: [
						"powershell.exe",
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						"[System.IO.File]::Move($env:PROMPT_STAGED, $env:PROMPT_TARGET)",
					];
		const result = await env.exec(command, { timeout: 15, env: { PROMPT_STAGED: staged, PROMPT_TARGET: path } }, ctx);
		if (!result.ok || result.value.exitCode !== 0) {
			ctx.abortSignal?.throwIfAborted();
			if (answered(await env.exists(path, ctx))) throw exists();
			throw invalid("args", "prompt: couldn't publish the new file on the machine");
		}
	} finally {
		const removed = await env.remove(staged, { force: true }, BACKGROUND_CONTEXT);
		if (!removed.ok) reportError("prompt: couldn't remove a staged file", removed.error, BACKGROUND_CONTEXT);
	}
}

function exists() {
	return invalid("args", "prompt: file already exists");
}
