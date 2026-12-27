import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	access,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { bundleChromium } from "../../apps/roam-mac/scripts/bundle-chromium.ts";
import { bundleHootyPlugins } from "../../apps/roam-mac/scripts/hooty-plugins.ts";
import {
	CHROMIUM_BYTES,
	CHROMIUM_VERSION,
} from "../../apps/roam-mac/scripts/pins/chromium.ts";

it("ships all desktop plugins without preview flags, tests or user plugins", async (t) => {
	const out = await mkdtemp(join(tmpdir(), "hooty-bundled-"));
	t.after(() => rm(out, { recursive: true, force: true }));
	await bundleHootyPlugins(
		resolve(import.meta.dirname, "../.."),
		out,
		CHROMIUM_VERSION,
	);
	assert.deepEqual((await readdir(join(out, "plugins"))).sort(), [
		"hooty-browser",
		"hooty-computer",
		"hooty-ui",
	]);
	const computer = join(out, "plugins", "hooty-computer");
	assert.equal(
		JSON.parse(await readFile(join(computer, "plugin.json"), "utf8")).name,
		"hooty.computer",
	);
	for (const path of await readdir(computer, { recursive: true })) {
		assert.match(path, /^(?:plugin\.json|web\.tsx|host|(?:host\/)?[^/]+\.ts)$/);
		assert.doesNotMatch(path, /\.test\.ts$/);
	}
	const folder = join(out, "plugins", "hooty-browser");
	const files = await readdir(folder, { recursive: true });
	for (const name of ["web.tsx", "server.ts", "worker.ts", "plugin.json"])
		assert.ok(files.includes(name));
	for (const name of ["test", "node_modules", "tsconfig.json", "package.json"])
		assert.ok(!files.includes(name));
	assert.equal(
		JSON.parse(await readFile(join(folder, "plugin.json"), "utf8")).name,
		"hooty.browser",
	);
	assert.ok(
		(await readFile(join(folder, "host", "embedded.ts"), "utf8")).includes(
			JSON.stringify(CHROMIUM_VERSION),
		),
	);
});

it("packs only top-level Computer Use facets and host sources, never Lab, tests, artifacts or links", async (t) => {
	const repo = await mkdtemp(join(tmpdir(), "hooty-computer-"));
	t.after(() => rm(repo, { recursive: true, force: true }));
	const plugins = join(repo, "plugins");
	for (const id of ["browser", "ui", "computer"]) {
		const root = join(plugins, `hooty-${id}`);
		await mkdir(join(root, "host"), { recursive: true });
		await writeFile(
			join(root, "plugin.json"),
			JSON.stringify({ name: `hooty.${id}` }),
		);
	}
	for (const name of ["server.ts", "worker.ts", "web.tsx", "host/embedded.ts"])
		await writeFile(join(plugins, "hooty-browser", name), "");
	const src = join(plugins, "hooty-computer");
	const wanted = [
		"plugin.ts",
		"contract.ts",
		"verbs.ts",
		"server.ts",
		"worker.ts",
		"web.tsx",
		"host/access.ts",
		"host/apps.ts",
		"host/bridge.ts",
		"host/frame.ts",
		"host/identity.ts",
		"host/interrupt.ts",
		"host/live.ts",
		"host/native.ts",
		"host/surface.ts",
		"host/surface-pipe.ts",
		"host/desk.ts",
		"host/runtime.ts",
		"host/catalog.ts",
		"host/desktop.ts",
	];
	for (const name of [
		...wanted,
		"new-facet.ts",
		"host/sealed.ts",
		"server.test.ts",
		"host/api.test.ts",
		"other.tsx",
		"host/login.tsx",
		"plugin.sh",
		"Package.swift",
	])
		await writeFile(join(src, name), name);
	for (const dir of [
		"Lab",
		"test",
		"Sources",
		".artifacts",
		"host/private",
		"fake.ts",
	]) {
		await mkdir(join(src, dir));
		await writeFile(join(src, dir, "secret.ts"), "excluded");
	}
	await symlink("../Lab/secret.ts", join(src, "host", "link.ts"));
	await symlink("Lab", join(src, "link.ts"));
	const staged = join(repo, "staged");
	await bundleHootyPlugins(repo, staged, CHROMIUM_VERSION);
	const dest = join(staged, "plugins", "hooty-computer");
	assert.deepEqual(
		(await readdir(dest, { recursive: true })).sort(),
		[...wanted, "plugin.json", "host"].sort(),
	);
	await rm(join(src, "server.ts"));
	await symlink("Lab/secret.ts", join(src, "server.ts"));
	await assert.rejects(
		bundleHootyPlugins(repo, join(repo, "bad"), CHROMIUM_VERSION),
		/server\.ts/,
	);
});

it(
	"binds the local QA label to the staged browser, never a release channel",
	{ skip: process.platform !== "darwin" },
	async (t) => {
		const root = resolve(import.meta.dirname, "../..");
		const tmp = await mkdtemp(join(tmpdir(), "hooty-qa-label-"));
		t.after(() => rm(tmp, { recursive: true, force: true }));
		const staged = join(tmp, "pi-roam/node_modules/@earendil-works/pi-roam");
		await bundleHootyPlugins(root, staged, CHROMIUM_VERSION);
		const label = (variant, feed) =>
			execFileSync(
				"/bin/bash",
				[
					"-c",
					'source scripts/variant.sh; load_variant && browser_qa_version "$1"',
					"test",
					tmp,
				],
				{
					cwd: join(root, "apps/roam-mac"),
					env: {
						PATH: "/usr/bin:/bin",
						PI_VARIANT: variant,
						PI_FEED_URL: feed,
					},
					encoding: "utf8",
					stdio: ["ignore", "pipe", "pipe"],
				},
			).trim();
		const version = JSON.parse(
			await readFile(join(root, "plugins/hooty-browser/package.json"), "utf8"),
		).version;
		assert.equal(label("dev", ""), version);
		assert.throws(() => label("public", ""));
		assert.throws(() => label("dev", "https://example.invalid/feed"));
	},
);

it("refuses a mismatched app or an incorrect offline archive without leaving a partial engine", async (t) => {
	const out = await mkdtemp(join(tmpdir(), "browser-integrity-"));
	t.after(() => rm(out, { recursive: true, force: true }));
	const app = join(out, "pi-roam/node_modules/@earendil-works/pi-roam");
	const repo = resolve(import.meta.dirname, "../..");
	const file = join(out, "offline.zip");
	await bundleHootyPlugins(repo, app, "1.2.3.4");
	await assert.rejects(bundleChromium(out, file), /pin disagree/);
	await rm(app, { recursive: true });
	await bundleHootyPlugins(repo, app, CHROMIUM_VERSION);
	const archive = await open(file, "wx");
	try {
		await assert.rejects(bundleChromium(out, file), /unexpected archive size/);
		await archive.truncate(CHROMIUM_BYTES);
		await assert.rejects(bundleChromium(out, file), /not the pinned build/);
	} finally {
		await archive.close();
	}
	await assert.rejects(access(join(out, "chromium")));
	assert.deepEqual((await readdir(out)).sort(), ["offline.zip", "pi-roam"]);
});
