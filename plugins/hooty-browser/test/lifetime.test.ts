import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BROWSER_SKIP } from "@earendil-works/pi-roam/v1/testing";
import { remoteOrigin } from "../attach.ts";
import {
	findChromium,
	launchChromium,
	stopChromium,
} from "../host/chromium.ts";
import { Runs } from "../host/runs.ts";
import { lockProfile, reapTasks } from "../host/storage.ts";

it("refuses stale generations after worker replacement, disconnect, timeout or late finish", () => {
	const ended: string[] = [];
	const runs = new Runs(({ run }) => ended.push(run));
	runs.begin("s", "1", "w", "a");
	runs.begin("s", "2", "w", "b");
	runs.begin("s", "1", "w2", "c");
	assert.throws(() => runs.check("s", "1", "a"));
	assert.throws(() => runs.check("different", "1", "c"));
	runs.finish({ session: "s", taskId: "1", worker: "w", run: "a" });
	runs.check("s", "1", "c");
	runs.endWorker("s", "w");
	assert.throws(() => runs.check("s", "2", "b"));
	runs.check("s", "1", "c");
	runs.expire(Date.now() + 3600_001);
	assert.throws(() => runs.check("s", "1", "c"));
	assert.deepEqual(ended, ["a", "b", "c"]);
});

it("never admits a relay, loopback, HTTP origin or another host to the device socket", () => {
	const origin = "https://device.example";
	const provenance = { kind: "remote", host: "device.example" } as const;
	assert.ok(remoteOrigin({ origin, provenance }));
	assert.ok(!remoteOrigin({ origin, provenance: { kind: "local" } }));
	assert.ok(
		!remoteOrigin({
			origin,
			provenance: { kind: "relayed", relay: "cloud", origin },
		}),
	);
	assert.ok(!remoteOrigin({ origin: "http://device.example", provenance }));
	assert.ok(!remoteOrigin({ origin: "https://other.example", provenance }));
});

it("sweeps only stale unheld temporary directories, never a link or another profile", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "hooty-reap-"));
	const dir = join(root, "browser", "tasks");
	const held = randomUUID(),
		stale = randomUUID(),
		link = randomUUID();
	t.after(() => rm(root, { recursive: true, force: true }));
	for (const name of [held, stale, "unrelated"])
		await mkdir(join(dir, name), { recursive: true });
	await symlink(join(dir, "unrelated"), join(dir, link), "dir");
	const release = lockProfile(join(dir, held));
	try {
		await reapTasks(root);
		assert.equal((await readdir(dir)).length, 4);
		await reapTasks(root, Date.now() + 7200_000);
		assert.deepEqual(
			(await readdir(dir)).sort(),
			[held, link, "unrelated"].sort(),
		);
	} finally {
		release();
	}
});

it(
	"runs an independent profile engine, rejects unsupported operations and restarts without replay",
	{ skip: BROWSER_SKIP },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "hooty-engine-"));
		t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
		const executable = findChromium();
		assert.ok(executable);
		const launch = () =>
			launchChromium({
				executable,
				userDataDir: join(root, "profile"),
				downloadsDir: join(root, "quarantine"),
			});
		const first = await launch();
		try {
			assert.ok(first.process.pid && first.process.pid !== process.pid);
			await assert.rejects(first.cdp.send("Unknown.method"), /unsupported/);
			await assert.rejects(
				first.cdp.send("Runtime.evaluate", { expression: "42" }),
				/unsupported/,
			);
			await assert.rejects(
				first.cdp.send("Runtime.callFunctionOn", {
					functionDeclaration: "function(){return true}",
				}),
				/unsupported/,
			);
			await assert.rejects(
				first.cdp.send("Hooty.drawVideo", {
					contextId: 1,
					key: "abc",
					jpeg: "not-a-frame",
				}),
				/unsupported/,
			);
			const exit = once(first.process, "exit");
			first.process.kill("SIGTERM");
			await exit;
			await assert.rejects(
				first.cdp.send("Target.createTarget", { url: "about:blank" }),
				/closed/,
			);
		} finally {
			await stopChromium(first.process);
		}
		const next = await launch();
		try {
			assert.ok(next.version);
			assert.notEqual(next.process.pid, first.process.pid);
		} finally {
			await stopChromium(next.process);
		}
	},
);
