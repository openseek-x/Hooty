// This is the allowlist for the desktop app, not a scan of the developer's plugins or local runtime.
import { cp, lstat, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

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
	] as const) {
		const src = join(repository, "plugins", name);
		const dest = join(installedRoam, "plugins", name);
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
