// Synthetic Mac launch only. The two .js files in each test's private folder are stand-ins, never pi-roam. Node
// makes an AF_UNIX socketpair for the 'pipe' in slot 4. The first test uses the real supervisor with a fake server.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";

const launch = JSON.stringify(new URL("../src/computer-launch.ts", import.meta.url));
const supervisor = JSON.stringify(new URL("../src/supervisor.ts", import.meta.url));
const prelude = `
	import assert from "node:assert/strict";
	import { spawnSync } from "node:child_process";
	import { existsSync, fstatSync, writeFileSync } from "node:fs";
	import { once } from "node:events";
	import { getCompileCacheDir, enableCompileCache, constants } from "node:module";
	import { ComputerLaunch } from ${launch};
	const slot = Symbol.for("com.hooty.app.computer.witness");
	const cli = process.argv[1];
	const root = process.cwd() + "/plugins";
	const dir = root + "/hooty-computer";
	const plugin = { root, name: "hooty-computer", dir, repo: dir, facets: { server: dir + "/server.ts" } };
	const script = { plugin, built: { kind: "script", links: [], inputs: [{file: plugin.facets.server}] } };
	const boot = async (route, plugins = [plugin], choices = new Map(), scripts = [script]) => {
		const options = route.uncached(async () => choices);
		assert.deepEqual(Object.keys(options), ["select"]);
		assert.equal(await options.select({plugins}), choices);
		route.offer(scripts);
	};
	const isSocket = () => { try { return fstatSync(4).isSocket(); } catch { return false; } };
`;

async function fixture(t: TestContext, program: string) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "cu-")));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, "dist"));
	const cli = join(root, "dist", "pi-roam.js");
	await writeFile(cli, prelude + program);
	await writeFile(join(root, "package.json"), '{"type":"module"}');
	const env = { HOME: root, TMPDIR: root, HOOTY_COMPUTER_FD: "4", NODE_DISABLE_COMPILE_CACHE: "1" };
	const run = async (
		args: string[],
		extra: NodeJS.ProcessEnv = {},
		fd: "ignore" | "pipe" | number | Socket = "pipe",
		ipc = false,
	) => {
		const child = spawn(process.execPath, [cli, ...args], {
			cwd: root,
			env: { ...env, ...extra },
			timeout: 20_000,
			stdio: ["ignore", "ignore", "pipe", ipc ? "ipc" : "ignore", fd],
		});
		let error = "";
		let answer = "";
		child.stderr?.on("data", (data) => {
			error += data;
		});
		child.stdio[4]?.on("data", (data) => {
			answer += data;
		});
		if (extra.SEND) (child.stdio[4] as Socket).write("hello\n");
		const [code] = await once(child, "close");
		const log = await readFile(join(root, "logs", "server.log"), "utf8").catch(() => "");
		assert.equal(code, 0, error + log);
		return { answer, log };
	};
	return { root, run };
}

describe("a computer launch", { skip: process.platform !== "darwin" }, () => {
	for (const exit of [1, 75]) {
		it(`passes just the first server a paused socket alongside IPC; not its worker or successor (exit ${exit})`, async (t) => {
			const { root, run } = await fixture(
				t,
				`
				const route = new ComputerLaunch("command", [cli]);
				assert.equal(process.env.HOOTY_COMPUTER_FD, undefined);
				if (!process.channel) {
					assert.equal(route.server, undefined);
					const here = process.cwd();
					const child = route.spawn([here + "/dist/supervisor.js", here, here, cli, "server"], { ...process.env, PI_ROAM_PI_DIRS: "{}" });
					assert(!isSocket());
					assert.equal((await once(child, "exit"))[0], 0);
				} else {
					assert.equal(process.channel.fd, 3);
					await boot(route);
					if (!existsSync("once")) {
						assert.equal(route.server, route);
						assert.equal(enableCompileCache().status, constants.compileCacheStatus.DISABLED);
						assert.equal(getCompileCacheDir(), undefined);
						writeFileSync("once", "");
						const take = process[slot];
						const socket = take();
						assert(socket.isPaused() && isSocket());
						assert.equal(take(), undefined);
						route.listening();
						assert(!(slot in process));
						const worker = spawnSync(process.execPath, ["-e", 'const { fstatSync } = require("node:fs"); process.exitCode = +(!!process.env.HOOTY_COMPUTER_FD || (' + isSocket + ')());']);
						assert.equal(worker.status, 0);
						const received = once(socket.ref(), "data");
						socket.resume();
						const [data] = await received;
						await new Promise(resolve => socket.write("server:" + data, resolve));
						process.send({ kind: "listening", port: 1 }, () => process.exit(${exit}));
					} else {
						assert(!isSocket() && !(slot in process));
						console.log("second: no witness");
						process.exit(0);
					}
				}
			`,
			);
			await writeFile(
				join(root, "dist", "supervisor.js"),
				`import { supervise } from ${supervisor};
				await supervise(process.argv[2], process.argv[3], process.argv.slice(4), 5);`,
			);
			const { answer, log } = await run(exit === 1 ? ["start"] : ["--pi", "other", "start"], { SEND: "1" });
			assert.equal(answer, "server:hello\n");
			assert.match(log, /second: no witness/);
		});
	}

	it("clears the hint and never takes a path, another number, file, TCP socket or unrelated command", async (t) => {
		const { root, run } = await fixture(
			t,
			`
			const route = new ComputerLaunch("command", [cli]);
			assert.equal(process.env.HOOTY_COMPUTER_FD, undefined);
			assert.equal(route.server, undefined);
			await boot(route);
			assert(!(slot in process));
			if (process.env.FILE) assert(fstatSync(4).isFile());
		`,
		);
		for (const args of [
			[],
			["login"],
			["restore"],
			["server"],
			["restart", "--replacing", "12"],
			["start", "--dir", root],
		])
			await run(args);
		await run(["start"], { PI_ROAM_HAND_OVER: "{}" });
		for (const hint of ["3", "04", join(root, "pi-roam.js")]) await run(["start"], { HOOTY_COMPUTER_FD: hint });
		await run(["start"], {}, "ignore");
		const file = await open(join(root, "dist", "pi-roam.js"));
		t.after(() => file.close());
		await run(["start"], { FILE: "1" }, file.fd);
		const tcp = createServer().listen(0, "127.0.0.1");
		t.after(() => {
			tcp.close();
		});
		await once(tcp, "listening");
		const address = tcp.address();
		assert.ok(address && typeof address !== "string");
		const socket = connect(address.port, "127.0.0.1");
		t.after(() => {
			socket.destroy();
		});
		await once(socket, "connect");
		await run(["start"], {}, socket);
	});

	it("will not substitute another program for the adjacent supervisor", async (t) => {
		const { root, run } = await fixture(
			t,
			`
			const route = new ComputerLaunch("command", [cli]);
			const here = process.cwd();
			const child = route.spawn([here + "/supervisor.js", here, here, cli, "server"], { ...process.env, PI_ROAM_PI_DIRS: "{}" });
			assert.equal((await once(child, "exit"))[0], 0);
			assert(!isSocket());
		`,
		);
		await writeFile(join(root, "supervisor.js"), `${prelude}assert(!isSocket() && !process.env.HOOTY_COMPUTER_FD);`);
		await run(["start"]);
	});

	it("does not offer on an unsafe cache, linked repository, foreign build input or absent built-in", async (t) => {
		const { root, run } = await fixture(
			t,
			`
			const route = new ComputerLaunch("command", [cli]);
			const mode = process.env.MODE;
			if (mode === "linked") plugin.repo = root + "-other";
			if (mode === "input") script.built.inputs.push({file: "/foreign/file.js"});
			if (mode === "link") script.built.links.push(dir + "/link.ts");
			await boot(route, [plugin], new Map(), mode === "missing" ? [] : [script]);
			assert(!isSocket() && !(slot in process));
		`,
		);
		const env = { PI_ROAM_PI_DIRS: "{}" };
		for (const MODE of ["linked", "input", "link", "missing"]) await run(["server"], { ...env, MODE }, "pipe", true);
		await run(["server"], { ...env, NODE_DISABLE_COMPILE_CACHE: "0" }, "pipe", true);
		await run(["server"], { ...env, NODE_COMPILE_CACHE: root }, "pipe", true);
	});

	it("guards real Chord selection, compilation and setup; revokes a claimed socket before apply or a new discovery", async (t) => {
		const { root, run } = await fixture(
			t,
			`
			import { BACKGROUND_CONTEXT as context } from ${JSON.stringify(import.meta.resolve("@earendil-works/chord/context"))};
			import { CodeCache, createPlugins } from ${JSON.stringify(import.meta.resolve("@earendil-works/chord/plugins"))};
			CodeCache.prototype.compile = () => assert.fail("server must not use cached code");
			const route = new ComputerLaunch("command", [cli]);
			const mode = process.env.MODE;
			const choices = new Map();
			if (mode === "excluded" || mode === "late") choices.set("other", {kind:"exclude", reason:"off"});
			const plugins = createPlugins({
				roots: [{path:root, installed:true, required:true}, {path:process.cwd()+"/own",required:false}],
				kinds: { server: {platform:"node", hostPackages:[]} },
				...route.uncached(async () => choices), onError: error => assert.fail(String(error)),
			}, context);
			try {
				const scripts = await plugins.scripts("server", context);
				assert.equal(plugins.discovery.choices, choices);
				route.offer(scripts);
				const host = {load(facets) { for (const {facet} of facets) facet.setup(); return {failed:[]}; }};
				const loaded = await plugins.load(host, {kind:"server",core:[],modules:{}}, context);
				assert.deepEqual(loaded.failed, []);
				route.listening();
				if (mode === "active") {
					assert.equal(process.otherSawSlot, false); // evaluated, but the slot was never there
					assert.equal(process.claimed, undefined);
				} else {
					assert.equal(process.otherSawSlot, undefined);
					assert.equal(process.claimed.destroyed, false);
					if (mode === "late") {
						choices.delete("other");
						await plugins.build([], context); // a new kind's first discovery, not an Apply
					} else route.close(); // Applying.prepare, full or targeted, even for built-ins only
					assert.equal(process.claimed.destroyed, true);
					route.offer(scripts);
				}
				assert(!(slot in process) && !route.server);
			} finally { await plugins.close(); }
		`,
		);
		const own = join(root, "own");
		const builtin = join(root, "plugins", "hooty-computer");
		await mkdir(own);
		await mkdir(builtin, { recursive: true });
		await writeFile(
			join(builtin, "server.ts"),
			`export default {setup() { process.claimed = process[Symbol.for("com.hooty.app.computer.witness")]?.(); }};`,
		);
		const server = (MODE: string) => run(["server"], { PI_ROAM_PI_DIRS: "{}", MODE }, "pipe", true);
		await server("empty");
		await writeFile(
			join(own, "other.server.ts"),
			`process.otherSawSlot = Symbol.for("com.hooty.app.computer.witness") in process; export default {setup() {}};`,
		);
		for (const mode of ["active", "excluded", "late"]) await server(mode);
	});

	it("discards an unclaimed server socket and never replaces an existing slot", async (t) => {
		const { run } = await fixture(
			t,
			`
			if (process.env.EXISTS) process[slot] = 42;
			const route = new ComputerLaunch("command", [cli]);
			await boot(route);
			const take = process[slot];
			route.listening();
			assert(!isSocket());
			if (process.env.EXISTS) assert.equal(process[slot], 42);
			else { assert(!(slot in process)); assert.equal(take(), undefined); }
		`,
		);
		for (const EXISTS of ["", "1"]) await run(["server"], { EXISTS, PI_ROAM_PI_DIRS: "{}" }, "pipe", true);
	});
});
