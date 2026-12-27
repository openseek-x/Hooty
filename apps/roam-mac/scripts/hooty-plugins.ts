// This is the allowlist for the desktop app, not a scan of the developer's plugins or local runtime.
import {
	copyFile,
	cp,
	lstat,
	mkdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { join, relative, sep } from "node:path";

// The Computer Use source directory also contains a Swift package, pilot apps and local build products.
// Only inspect these two directories, never descend into other trees or follow links.
async function bundleComputer(src: string, dest: string) {
	for (const dir of ["", "host"]) {
		const from = join(src, dir);
		if (!(await lstat(from)).isDirectory())
			throw Error(`Expected a Computer Use directory: ${from}`);
		const to = join(dest, dir);
		await mkdir(to); // Do not merge with a previously populated directory.
		// Exact file names only: in particular never ship the pilot-only
		// sealed registry or newly added local experiments by extension.
		const files = dir
			? [
					"access.ts",
					"apps.ts",
					"bridge.ts",
					"catalog.ts",
					"desk.ts",
					"desktop.ts",
					"frame.ts",
					"identity.ts",
					"interrupt.ts",
					"live.ts",
					"native.ts",
					"runtime.ts",
					"surface.ts",
					"surface-pipe.ts",
				]
			: [
					"plugin.json",
					"plugin.ts",
					"contract.ts",
					"verbs.ts",
					"server.ts",
					"worker.ts",
					"web.tsx",
				];
		for (const file of files) {
			const source = join(from, file);
			const stat = await lstat(source);
			if (!stat.isFile() || stat.nlink !== 1)
				throw Error(`Unexpected Computer Use input: ${source}`);
			await copyFile(source, join(to, file));
		}
	}
}

export async function bundleHootyPlugins(
	repository: string,
	installedRoam: string,
	version: string,
) {
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(version))
		throw new Error("Invalid Chromium version");
	for (const [name, id] of [
		["hooty-ui", "hooty.ui"],
		["hooty-browser", "hooty.browser"],
		["hooty-computer", "hooty.computer"],
	] as const) {
		const src = join(repository, "plugins", name);
		const dest = join(installedRoam, "plugins", name);
		if (name === "hooty-computer") await bundleComputer(src, dest);
		else
			await cp(src, dest, {
				recursive: true,
				force: false,
				errorOnExist: true,
				filter: async (path) => {
					const first = relative(src, path).split(sep)[0];
					if (
						[
							"test",
							"package.json",
							"tsconfig.json",
							"node_modules",
							".DS_Store",
						].includes(first)
					)
						return false;
					const entry = await lstat(path);
					if (!entry.isDirectory() && !entry.isFile())
						throw Error(`Unexpected entry in ${name}: ${path}`);
					return true;
				},
			});
		const manifest = JSON.parse(
			await readFile(join(dest, "plugin.json"), "utf8"),
		);
		if (manifest.name !== id)
			throw Error(`Expected ${id} in the desktop build`);
		if (name === "hooty-browser") {
			for (const file of [
				"server.ts",
				"web.tsx",
				"worker.ts",
				"host/embedded.ts",
			])
				if (!(await lstat(join(dest, file))).isFile())
					throw Error(`Missing ${file}`);
			await writeFile(
				join(dest, "host/embedded.ts"),
				`// This runtime and its browser are one versioned unit.\nexport const embeddedVersion: string | undefined = ${JSON.stringify(version)};\n`,
			);
		}
	}
}
