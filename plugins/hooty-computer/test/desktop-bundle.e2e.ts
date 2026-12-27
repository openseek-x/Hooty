import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { runtime } from "../host/runtime.ts";
import { tool } from "./agent-choice.ts";
import { plugin } from "./setup.ts";

// The only externally executable path is a *freshly staged*, ad-hoc
// negative fixture. Never run these commands against a user's installation.
const root = realpathSync(process.env.COMPUTER_TEST_STAGE ?? "");
if (
	!root.startsWith(realpathSync(join(plugin, ".artifacts")) + "/desktop.") ||
	!/^desktop\.[a-zA-Z0-9]{6}$/.test(root.split("/").at(-1)!)
)
	throw Error("bad stage");
const app = join(root, "Hooty Dev.app/Contents/Helpers/Hooty Computer.app");
const packaged = join(root, "runtime/plugins/hooty-computer");
it("ad-hoc helper rejects direct Node, legacy pilot and CLI entrypoints before AX, UI or metadata", () => {
	const report = spawnSync("/usr/bin/codesign", ["-dvvv", app], {
		encoding: "utf8",
	});
	assert.equal(report.status, 0);
	assert.match(report.stderr, /^Signature=adhoc$/m);
	assert.match(report.stderr, /^Identifier=com\.hooty\.app\.dev\.computer$/m);
	const token = randomUUID().toUpperCase();
	for (const args of [
		["--relay"],
		["--witness"],
		["--surface-smoke"],
		["--desktop-relay", token, "17"],
		["--pilot", token, "17"],
		["--desktop", token, "17"],
	]) {
		const result = spawnSync(join(app, "Contents/MacOS/ComputerBridge"), args, {
			input: '{"op":"preflight"}\n',
			timeout: 4000,
			env: { LANG: "en_US.UTF-8" },
			encoding: "utf8",
		});
		assert.equal(result.status, 77, args[0]);
		assert.equal(result.stdout, "");
	}
});
it("packaged facets: real isolated Pi Worker offers native; a missing witness can neither enumerate nor prompt", async () => {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, packaged] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("desktop", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [packaged] }, context);
		try {
			const code =
				tool +
				`const before=await tools.hooty__computer__tools__status({}); const r=await ask({op:'open',app:'TextEdit',reason:'查看文稿'});return JSON.stringify([before.status,!!before.message,r.status,!!r.message,r.windows??null]);`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			assert.equal(
				(await h.ask("查看文稿编辑器是否可用，不打开应用", context)).status,
				"done",
			);
			const result = h.results().at(-1)!;
			assert.equal(result.isError, false, result.text.slice(0, 175));
			assert.deepEqual(JSON.parse(result.text.trimEnd().split("\n").at(-1)!), [
				"host_unavailable",
				true,
				"host_unavailable",
				true,
				null,
			]);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

// A private fake transport may claim a launch symbol in a test process.
// Neither the symbol nor a well-shaped frame authenticates an ad-hoc app.
it("packaged server consumes a single inherited Unix socket during registration and closes a forged witness", async () => {
	const slot = Symbol.for("com.hooty.app.computer.witness");
	assert.equal(slot in process, false);
	const dir = mkdtempSync("/private/tmp/hooty-witness.");
	const path = join(dir, "w");
	const sockets = createServer();
	sockets.listen(path);
	await once(sockets, "listening");
	const incoming = once(sockets, "connection");
	const client = createConnection(path);
	client.pause();
	const [peer] = await incoming;
	let claims = 0;
	Object.defineProperty(process, slot, {
		configurable: true,
		value: () => {
			claims++;
			Reflect.deleteProperty(process, slot);
			return client;
		},
	});
	const handshake = once(peer, "data");
	try {
		const server = await testServer(
			{ plugins: [TEST_MODEL_PROVIDER, packaged] },
			context,
		);
		try {
			assert.equal(claims, 1);
			const [hello] = await handshake;
			assert.equal(hello.toString(), `${process.pid}\n`);
			const closed = once(peer, "close");
			peer.write(
				JSON.stringify({
					application: join(root, "Hooty Dev.app"),
					id: "com.hooty.app.dev",
					team: "Z123456789",
					slot: randomUUID().toUpperCase(),
					hash: "0".repeat(40),
					pid: "34",
				}) + "\n",
			);
			await closed;
			const desk = await until(
				await server.host.registry(runtime, context),
				(x) => !!x,
				within("forged witness", context),
			);
			assert.ok(desk);
			assert.ok(desk.begin("scope", "task"));
			assert.deepEqual(await desk.nativeStatus("scope", "task"), {
				status: "host_unavailable",
			});
			assert.deepEqual(
				await desk.invoke("scope", "task", {
					op: "native",
					request: { op: "candidates", intent: "text" },
				}),
				{ status: "host_unavailable" },
			);
			assert.deepEqual(server.errors, []);
		} finally {
			await server.close(context);
		}
	} finally {
		Reflect.deleteProperty(process, slot);
		client.destroy();
		peer.destroy();
		sockets.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
