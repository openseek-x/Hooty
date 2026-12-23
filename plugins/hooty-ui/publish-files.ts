// 发布前挑文件：一个文件，或者一个文件夹里能发的。用会话自己的环境读，所以会话在别的机器上跑也一样。
//
// 不传的：点开头的文件和文件夹（`.env`、`.git`）、`node_modules`、快捷方式（免得跟着跑到文件夹外面）、云端不收的类型。
// 点名要发这样的一个文件，就直接说不行；文件夹里有，就跳过，再告诉 AI 跳过了哪些。里面有私钥的整个不发。

import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { Ticket } from "./publishing.ts";

/** 一个要传的文件。`path` 是在文件夹里的位置，用 `/` 分开。 */
export type PickedFile = { readonly path: string; readonly bytes: Uint8Array<ArrayBuffer> };

/** 挑好的文件，和跳过了什么。`name` 是这个文件或文件夹自己的名字。 */
export type Picked = {
	readonly name: string;
	readonly files: readonly PickedFile[];
	readonly leftOut: readonly string[];
};

export type Limits = Pick<Ticket, "types" | "max_file" | "max_bytes" | "max_files" | "max_path">;

/** 最多翻多少个文件夹和文件，免得有人让它发布整个硬盘。 */
const LOOK_MAX = 20_000;
/** 一次读多少：会话在别的机器上时，太大的一块不好传。 */
const PIECE = 1024 * 1024;

export async function pick(env: ExecutionEnv, path: string, limits: Limits, context: Context): Promise<Picked> {
	const root = took(await env.absolutePath(path, context));
	const info = took(await env.fileInfo(root, context));
	if (info.kind === "directory") return folder(env, root, info.name, limits, context);
	const why = info.kind === "symlink" ? "it is a symbolic link; give the real file" : unfit(info.name, limits);
	if (why !== undefined) throw new Error(`${info.name} can't be published: ${why}.`);
	const found = [{ at: root, path: info.name.normalize("NFC"), size: info.size }];
	return { name: info.name, files: await read(env, found, limits, context), leftOut: [] };
}

type Found = { readonly at: string; readonly path: string; readonly size: number };

async function folder(env: ExecutionEnv, root: string, name: string, limits: Limits, context: Context) {
	const files: Found[] = [];
	const leftOut: string[] = [];
	const folders = [{ at: root, inside: "" }];
	let looked = 0;
	for (let next = folders.shift(); next !== undefined; next = folders.shift()) {
		const entries = took(await env.listDir(next.at, context));
		looked += entries.length;
		if (looked > LOOK_MAX)
			throw new Error(`${name} holds too many files. Put what should be published in a folder of its own.`);
		for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
			if (JUNK.has(entry.name)) continue;
			const path = `${next.inside}${entry.name}`.normalize("NFC");
			if (entry.kind === "directory" && !hidden(entry.name)) {
				folders.push({ at: entry.path, inside: `${path}/` });
			} else if (entry.kind !== "file" || unfit(path, limits) !== undefined) {
				leftOut.push(entry.kind === "directory" ? `${path}/` : path);
			} else {
				files.push({ at: entry.path, path, size: entry.size });
				if (files.length > limits.max_files)
					throw new Error(
						`${name} holds more than ${limits.max_files} files to publish. Publish a smaller folder.`,
					);
			}
		}
	}
	if (files.length === 0) throw new Error(`${name} holds nothing that can be published.`);
	if (files.length > 1 && !files.some(({ path }) => FIRST.test(path)))
		throw new Error(`${name} needs an index.html or index.md at its top: that is what opens first.`);
	return { name, files: await read(env, files, limits, context), leftOut };
}

/** 文件夹打开时先看的那一页，和云端认的一样。 */
const FIRST = /^index\.(?:html?|md)$/i;

/** 系统自己放的，跳过了也不用提。 */
const JUNK: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

function hidden(name: string): boolean {
	return name.startsWith(".") || name === "node_modules";
}

/** 这个文件为什么不能发；能发是 `undefined`。 */
function unfit(path: string, { types, max_path }: Limits): string | undefined {
	const name = path.slice(path.lastIndexOf("/") + 1);
	if (hidden(name)) return "names starting with a dot stay private";
	const type = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
	if (type === undefined || !types.includes(type)) return "Hooty Cloud doesn't take this type of file";
	// biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要挡住它们，这样的名字进不了网址。
	if (/[\\\u0000-\u001f\u007f-\u009f]/.test(path) || Buffer.byteLength(path) > max_path)
		return "its name can't be part of a link";
	return undefined;
}

async function read(
	env: ExecutionEnv,
	found: readonly Found[],
	limits: Limits,
	context: Context,
): Promise<PickedFile[]> {
	// 先按大小算一遍，超了就不用读。
	const big = found.find(({ size }) => size > limits.max_file);
	if (big !== undefined) throw new Error(`${big.path} is too large: a file can have ${megabytes(limits.max_file)}.`);
	if (found.reduce((sum, { size }) => sum + size, 0) > limits.max_bytes)
		throw new Error(`Too large: one link can hold ${megabytes(limits.max_bytes)} in all.`);
	const files: PickedFile[] = [];
	for (const { at, path, size } of found) {
		const bytes = await whole(env, at, path, size, context);
		const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (raw.includes("PRIVATE KEY") && PRIVATE_KEY.test(raw.toString("latin1")))
			throw new Error(`${path} holds a private key. Nothing was published. Take it out first.`);
		files.push({ path, bytes });
	}
	return files;
}

/** 真的私钥，后面跟着一长串内容；文章里只提到这个开头的不算。JSON 里的换行是 `\n` 两个字。 */
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\s|\\[nr])*[A-Za-z0-9+/=]{40}/;

async function whole(
	env: ExecutionEnv,
	at: string,
	path: string,
	size: number,
	context: Context,
): Promise<Uint8Array<ArrayBuffer>> {
	const reader = took(await env.openBinaryReader(at, { noFollow: true }, context));
	try {
		const bytes = new Uint8Array(size);
		for (let done = 0; done < size; ) {
			const piece = took(await reader.read(done, Math.min(PIECE, size - done), context));
			if (piece.length === 0) throw new Error(`${path} changed while it was read. Try again.`);
			bytes.set(piece, done);
			done += piece.length;
		}
		return bytes;
	} finally {
		await reader.close(context);
	}
}

function megabytes(bytes: number): string {
	return `at most ${Math.floor(bytes / 1024 / 1024)} MB`;
}

/** 环境的回答：不行就把原因抛出去，AI 会看到。 */
function took<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error }): T {
	if (!result.ok) throw result.error;
	return result.value;
}
