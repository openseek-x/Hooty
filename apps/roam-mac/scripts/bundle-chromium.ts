// Build host only. The application never fetches, extracts or updates an executable.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	chmod,
	lstat,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	CHROMIUM_BYTES,
	CHROMIUM_SHA256,
	CHROMIUM_URL,
	CHROMIUM_VERSION,
} from "./pins/chromium.ts";

// Even a developer's pre-fetched file must match the exact archive. No mirror or redirect on failure.
async function archive(work: string, source?: string) {
	const file = join(work, "engine.zip");
	let stream: AsyncIterable<Uint8Array>;
	if (source) {
		const stat = await lstat(source);
		if (!stat.isFile() || stat.size !== CHROMIUM_BYTES)
			throw Error("Chromium: unexpected archive size or file type");
		stream = createReadStream(source);
	} else {
		const result = await fetch(CHROMIUM_URL, {
			redirect: "error",
			signal: AbortSignal.timeout(600000),
		});
		if (
			result.status !== 200 ||
			!result.body ||
			Number(result.headers.get("content-length")) !== CHROMIUM_BYTES
		) {
			await result.body?.cancel();
			throw Error(`Chromium: unexpected download response (${result.status})`);
		}
		stream = result.body;
	}
	const hash = createHash("sha256");
	let total = 0;
	async function* bytes() {
		for await (const chunk of stream) {
			total += chunk.byteLength;
			if (total > CHROMIUM_BYTES) throw Error("Chromium: download too large");
			hash.update(chunk);
			yield chunk;
		}
	}
	await writeFile(file, bytes(), { flag: "wx", mode: 0o600 });
	if (total !== CHROMIUM_BYTES || hash.digest("hex") !== CHROMIUM_SHA256)
		throw Error("Chromium: archive is not the pinned build");
	return file;
}

export async function bundleChromium(runtime: string, source?: string) {
	const plugin = join(
		runtime,
		"pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-browser",
	);
	const code = await readFile(join(plugin, "host/embedded.ts"), "utf8");
	if (
		!code.includes(
			`export const embeddedVersion: string | undefined = ${JSON.stringify(CHROMIUM_VERSION)};`,
		)
	)
		throw Error("Chromium: plugin and build pin disagree");
	const work = await mkdtemp(join(runtime, ".engine-"));
	try {
		const file = await archive(work, source);
		execFileSync("/usr/bin/unzip", ["-q", file, "-d", work], {
			timeout: 120000,
		});
		const folder = join(work, "chrome-headless-shell-mac-arm64");
		for (const rel of await readdir(folder, { recursive: true })) {
			const path = join(folder, rel);
			const stat = await lstat(path);
			if (!stat.isFile() && !stat.isDirectory())
				throw Error(`Chromium: unexpected entry ${rel}`);
			const native = rel === "chrome-headless-shell" || rel.endsWith(".dylib");
			if (
				native &&
				execFileSync("/usr/bin/lipo", ["-archs", path], {
					encoding: "utf8",
					timeout: 15000,
				}).trim() !== "arm64"
			)
				throw Error(`Chromium: wrong architecture for ${rel}`);
			await chmod(path, stat.isDirectory() || native ? 0o755 : 0o644);
		}
		for (const required of [
			"ABOUT",
			"LICENSE.headless_shell",
			"chrome-headless-shell",
			"icudtl.dat",
		])
			if (!(await lstat(join(folder, required))).isFile())
				throw Error(`Chromium: missing ${required}`);
		await chmod(folder, 0o755);
		await rename(folder, join(runtime, "chromium"));
		console.log(`Chromium ${CHROMIUM_VERSION} (mac-arm64, SHA-256 checked)`);
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	const runtime = process.argv[2];
	if (
		!runtime ||
		process.argv.length !== 3 ||
		process.platform !== "darwin" ||
		process.arch !== "arm64"
	)
		throw Error(
			"Usage: node scripts/bundle-chromium.ts <staging runtime> on macOS arm64",
		);
	await bundleChromium(resolve(runtime), process.env.HOOTY_BUILD_CHROMIUM_ZIP);
}
