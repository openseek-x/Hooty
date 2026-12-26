// A release launcher rather than the test harness. No installed Hooty, user
// configuration, helper, model, browser, TCC or attached daily Pi is used.
// Never print the CLI's stdout: a normal start may offer a one-time owner link.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
	existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { buildRelease } from "../../../apps/roam/scripts/build-release.ts";
import { bundleHootyPlugins } from "../../../apps/roam-mac/scripts/hooty-plugins.ts";
import { CHROMIUM_VERSION } from "../../../apps/roam-mac/scripts/pins/chromium.ts";

async function exercise(cli, external) {
	const root = mkdtempSync("/private/tmp/hooty-workbench.");
	const args = [cli, "--pi", "cu-test"];
	// A deliberately invalid origin disables catalog refresh. Non-default
	// named Pi in a fresh HOME asks the OS for a new loopback port.
	const env = {
		HOME: root,
		TMPDIR: root,
		LANG: "en_US.UTF-8",
		PATH: "/usr/bin:/bin:/usr/sbin",
		NODE_DISABLE_COMPILE_CACHE: "1",
		PI_ROAM_MODEL_CATALOG: "offline",
	};
	const options = { env, cwd: root, timeout: 33000 };
	const where = spawnSync(process.execPath, [...args, "paths", "--json"], {
		...options,
		encoding: "utf8",
	});
	assert.equal(where.status, 0);
	const paths = JSON.parse(where.stdout);
	for (const key of ["config", "data", "state", "cache"])
		assert.ok(paths[key].startsWith(root + "/"), key);
	const seen = join(root, "seen");
	if (external) {
		const dir = join(paths.config, "plugins", "example");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(
			join(dir, "plugin.json"),
			JSON.stringify({
				name: "example.noop",
				version: "0.1.0",
				title: "synthetic",
				description: "offline test fixture",
				icon: "computer",
				requires: [],
			}),
		);
		writeFileSync(
			join(dir, "server.ts"),
			`import {defineFacet} from '@earendil-works/pi-roam/v1';import {writeFileSync} from 'node:fs';export default defineFacet(()=>{writeFileSync(${JSON.stringify(seen)},'seen')});`,
		);
	}
	const child = spawn(process.execPath, [...args, "start"], {
		...options,
		env: { ...env, HOOTY_COMPUTER_FD: "4" },
		stdio: ["ignore", "ignore", "ignore", "ignore", "pipe"],
	});
	let hello = "";
	const peer = child.stdio[4];
	peer.on("data", (b) => {
		hello += b;
	});
	peer.on("error", () => {});
	try {
		const [code] = await once(child, "exit");
		assert.equal(code, 0);
		for (let i = 0; i < 80 && !hello && !peer.destroyed; i++) await pause(50);
		assert.equal(existsSync(seen), external, "the sample must actually load");
		if (external) assert.equal(hello, "");
		else {
			assert.match(hello, /^[1-9]\d*\n$/);
			peer.write('{"invalid":true}\n');
		}
		for (let i = 0; i < 80 && !peer.destroyed; i++) await pause(50);
		assert.ok(peer.destroyed, "a forged witness must disconnect");
	} finally {
		peer.destroy();
		const stop = spawnSync(process.execPath, [...args, "stop"], {
			...options,
			stdio: "ignore",
		});
		assert.equal(
			stop.status,
			0,
			`failed to stop the isolated server under ${root}`,
		);
		rmSync(root, { force: true, recursive: true });
	}
	console.log(
		external
			? "External plugin loaded. No witness passed."
			: "Built-ins only. Received the server PID. Invalid peer disconnected.",
	);
}
assert.equal(process.platform, "darwin");
const repo = resolve(import.meta.dirname, "../../..");
const base = join(repo, "plugins/hooty-computer/.artifacts");
mkdirSync(base, { recursive: true });
const dest = mkdtempSync(join(base, "workbench."));
try {
	const release = await buildRelease(join(dest, "dist"));
	for (const file of ["docs", "plugins", "schemas", "config", "src/web/public"])
		cpSync(join(repo, "apps/roam", file), join(dest, file), {
			recursive: true,
		});
	copyFileSync(
		join(repo, "apps/roam/package.json"),
		join(dest, "package.json"),
	);
	await bundleHootyPlugins(repo, dest, CHROMIUM_VERSION);
	console.log("Isolated CLI built:", release.files.length, "files");
	const cli = join(dest, "dist/pi-roam.js");
	await exercise(cli, false);
	await exercise(cli, true);
} finally {
	rmSync(dest, { recursive: true, force: true });
}
