// Builds the pieces (manifest.json + files/) for Hooty's macOS internal test channel from this checkout. Unlike the
// upstream `install-pieces.ts`, it needs neither the upstream repository's workspace packages nor prebuilt
// `packages/env/bin` daemons: Hooty's Pi Roam is built here, packed and installed in an isolated folder from npm
// (Hooty's dependencies are npm packages), the pi-env daemons come from that installed `@earendil-works/pi-env`, and
// Hooty's own `plugins/hooty-ui` is added to the installed package's shipped plugins so the app carries it.
//
// Run with the pinned Node (scripts/pins/pins.env's NODE_VERSION), from anywhere:
//
//   node apps/roam-mac/scripts/pieces-hooty.ts --out <folder outside the repository> [--force]
//
// The output is what scripts/payload.sh takes: manifest.json and files/ (the node piece for darwin-arm64, the Pi Roam
// piece, and one pi-env piece per system). Needs npm on the PATH; npm runs with this Node.
import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
	DAEMON_SYSTEMS,
	daemonPath,
	daemonVersion,
	esbuildPackage,
	manifestText,
	nodePiece,
	nodePins,
	POSIX_NODE_PLATFORMS,
	piRoamEntries,
	piRoamFileCheck,
	type Manifest,
	type NodePlatform,
	type Piece,
} from "../../roam/scripts/install-pieces.ts";
import { realOf, within } from "../../roam/scripts/release-local.ts";
import { writeTarGz } from "../../roam/scripts/tar-gz.ts";

const USAGE = `Usage: node apps/roam-mac/scripts/pieces-hooty.ts --out <dir> [--force]

  --out <dir>   Where the pieces go, outside the repository: manifest.json and files/
  --force       Replace the manifest.json and files/ a previous run left in <dir>`;

const MAC = dirname(dirname(fileURLToPath(import.meta.url)));
const REPOSITORY = resolve(MAC, "..", "..");
const ROAM = join(REPOSITORY, "apps", "roam");
const PLUGIN = join(REPOSITORY, "plugins", "hooty-ui");

/** Runs git in the repository and answers its output, trimmed (UTC for dates). */
function git(args: readonly string[]): string {
	return execFileSync("git", ["-C", REPOSITORY, ...args], {
		encoding: "utf8",
		env: { ...process.env, TZ: "UTC" },
		timeout: 60_000,
	}).trim();
}

/** Runs npm in `cwd` with this Node first on the PATH, and answers what it printed. */
function npm(args: readonly string[], cwd: string): string {
	return execFileSync("npm", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
		env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` },
	});
}

/** The output folder `out`, ready: made when missing, used when empty, `--force` clearing what a previous run made. */
async function prepareOut(out: string, force: boolean): Promise<string> {
	const path = await realOf(resolve(out));
	const repository = await realpath(REPOSITORY);
	if (within(repository, path) || within(path, repository)) {
		throw new Error(`pieces-hooty: ${path} must be outside the repository, and not above it`);
	}
	await mkdir(path, { recursive: true });
	const present = await readdir(path);
	if (present.some((name) => name !== "manifest.json" && name !== "files")) {
		throw new Error(`pieces-hooty: ${path} holds something else than pieces of this script; not touched`);
	}
	if (present.length > 0 && !force) throw new Error(`pieces-hooty: ${path} holds pieces (pass --force)`);
	for (const name of ["manifest.json", "files"]) await rm(join(path, name), { recursive: true, force: true });
	await mkdir(join(path, "files"));
	return path;
}

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		force: { type: "boolean", default: false },
		help: { type: "boolean", default: false },
	},
});
if (values.help || values.out === undefined) {
	console.log(USAGE);
	process.exit(values.help ? 0 : 2);
}

// The pieces give their files the modes of 0755 and 0644, whatever the caller's umask.
process.umask(0o022);

const pins = nodePins(await readFile(join(MAC, "scripts", "pins", "pins.env"), "utf8"));
if (`v${process.versions.node}` !== pins.version) {
	throw new Error(`pieces-hooty: run with Node ${pins.version} (this is v${process.versions.node})`);
}
const out = await prepareOut(values.out, values.force);
const files = join(out, "files");
const work = await mkdtemp(join(tmpdir(), "hooty-pieces-"));
try {
	const build = git(["log", "-1", "--format=%cd", "--date=format-local:%Y%m%d%H%M"]);
	const head = git(["rev-parse", "HEAD"]);
	const changed = (): boolean => git(["status", "--porcelain", "--untracked-files=normal"]) !== "";
	const changedBefore = changed();

	// 1. Pi Roam's build: dist/ (the bundles, the compiled API and the page's entry).
	npm(["run", "build"], ROAM);

	// 2. Pack this checkout's Pi Roam and install it in an isolated folder from npm. No lifecycle script of a dependency
	// runs, as a user installing from npm would not have them run either.
	const packDir = join(work, "pack");
	await mkdir(packDir);
	const packed = JSON.parse(npm(["pack", "--json", "--pack-destination", packDir], ROAM)) as [
		{ readonly filename: string },
	];
	const tarball = join(packDir, packed[0].filename);
	const install = join(work, "install");
	await mkdir(install);
	await writeFile(
		join(install, "package.json"),
		`${JSON.stringify(
			{ private: true, type: "module", dependencies: { "@earendil-works/pi-roam": `file:${tarball}` } },
			null,
			"\t",
		)}\n`,
	);
	npm(["install", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"], install);
	const modules = join(install, "node_modules");
	const installedRoam = join(modules, "@earendil-works", "pi-roam");
	const found = await lstat(installedRoam).catch(() => undefined);
	if (found?.isDirectory() !== true) throw new Error(`pieces-hooty: the install has no ${installedRoam}`);

	// 3. Hooty's patches to the npm packages, on the isolated install too: pi-durable's compaction output cap, and the
	// source entries that point at files the published packages do not carry.
	execFileSync(process.execPath, [join(REPOSITORY, "scripts", "fix-deps.mjs"), join(modules, "@earendil-works")], {
		stdio: "inherit",
	});

	// 4. Hooty's UI plugin as a shipped plugin of the installed package, as the dev instance loads it (without its tests
	// and the files the dev sync leaves out).
	const pluginOut = join(installedRoam, "plugins", "hooty-ui");
	await cp(PLUGIN, pluginOut, {
		recursive: true,
		filter: (source) => {
			const rel = relative(PLUGIN, source);
			return rel !== "test" && !rel.startsWith("test/") && rel !== "tsconfig.json" && rel !== "package.json";
		},
	});
	const pluginManifest = await lstat(join(pluginOut, "plugin.json")).catch(() => undefined);
	if (pluginManifest?.isFile() !== true) throw new Error(`pieces-hooty: ${pluginOut} holds no plugin.json`);

	// 5. esbuild: the same version as Pi Roam's dependency, from the repository's lock, for the Pi Roam piece's links
	// and the node piece's binary.
	const roamPackage = JSON.parse(await readFile(join(ROAM, "package.json"), "utf8")) as {
		readonly dependencies: Readonly<Record<string, string>>;
	};
	const esbuildVersion = roamPackage.dependencies.esbuild!;
	const installedEsbuild = JSON.parse(await readFile(join(modules, "esbuild", "package.json"), "utf8")) as {
		readonly version: string;
	};
	if (installedEsbuild.version !== esbuildVersion) {
		throw new Error(`pieces-hooty: the install has esbuild ${installedEsbuild.version}, not ${esbuildVersion}`);
	}
	const lock = JSON.parse(await readFile(join(REPOSITORY, "package-lock.json"), "utf8")) as {
		readonly packages: Readonly<Record<string, { readonly version: string; readonly resolved: string; readonly integrity: string }>>;
	};
	const esbuild = new Map<NodePlatform, { readonly folder: string; readonly binary: string }>();
	for (const platform of POSIX_NODE_PLATFORMS) {
		esbuild.set(platform, await esbuildPackage(platform, esbuildVersion, lock.packages, work));
	}

	// 6. The node piece for the app's platform (darwin-arm64), with the pinned Node and esbuild's binary.
	const darwin = esbuild.get("darwin-arm64")!;
	const nodePieces: Record<string, Piece> = {
		"darwin-arm64": await nodePiece(
			pins,
			"darwin-arm64",
			{ version: esbuildVersion, binary: darwin.binary },
			{} as never,
			work,
			files,
		),
	};

	// 7. The pi-env daemons of the installed package, one piece per system.
	const envBin = join(modules, "@earendil-works", "pi-env", "bin");
	const piEnvVersion = daemonVersion(
		execFileSync(join(envBin, daemonPath("darwin-arm64")), ["--version"], { encoding: "utf8", timeout: 60_000 }),
	);
	const piEnv: Record<string, Piece> = {};
	for (const system of DAEMON_SYSTEMS) {
		const path = daemonPath(system);
		const daemon = await lstat(join(envBin, path)).catch(() => undefined);
		if (daemon?.isFile() !== true) throw new Error(`pieces-hooty: ${join(envBin, path)} is missing`);
		if ((daemon.mode & 0o111) !== 0o111) throw new Error(`pieces-hooty: ${join(envBin, path)} is not executable`);
		const file = `pi-env-${piEnvVersion}-${system}.tar.gz`;
		const written = await writeTarGz(join(files, file), [
			{ kind: "folder", path: `pi-env-${system}` },
			{ kind: "file", path, source: join(envBin, path), executable: true },
		]);
		piEnv[system] = { file, ...written };
	}

	// 8. The Pi Roam piece: the install's node_modules, with pi-env's bin and @esbuild replaced by the links
	// payload.sh fills in.
	const entries = await piRoamEntries(
		modules,
		join(ROAM, "scripts", "pi-roam-launcher.sh"),
		new Map([...esbuild].map(([platform, found]) => [platform, found.folder])),
	);
	const roamFile = `pi-roam-${build}.tar.gz`;
	const written = await writeTarGz(
		join(files, roamFile),
		entries,
		piRoamFileCheck([install, await realpath(install)]),
	);
	const piRoam: Piece = { file: roamFile, ...written };

	// 9. The manifest, naming the commit (with `-dirty` for uncommitted changes, as the app's build.json does).
	const sha = `${head}${changedBefore || changed() ? "-dirty" : ""}`;
	const manifest: Manifest = {
		build,
		sha,
		node: pins.version,
		piEnv: piEnvVersion,
		pieces: { "pi-roam": piRoam, node: nodePieces, piEnv },
	};
	await writeFile(join(out, "manifest.json"), manifestText(manifest));
	for (const piece of [piRoam, ...Object.values(nodePieces), ...Object.values(piEnv)]) {
		console.log(`${piece.file}  ${(piece.size / 1024 / 1024).toFixed(1)} MiB`);
	}
	console.log(`\nPieces of ${build} (${sha}): ${out}`);
} finally {
	await rm(work, { recursive: true, force: true });
}
