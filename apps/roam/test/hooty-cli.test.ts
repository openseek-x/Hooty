import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { promisify } from "node:util";
import { COMMAND, version } from "../src/install.ts";
import { askServer } from "../src/local-socket.ts";
import { envWithHome, PROBE, pluginFile, temporaryHome } from "./support.ts";

it(
	"Hooty's command starts fresh and cannot target an existing Pi",
	{ skip: process.platform !== "darwin" },
	async (t) => {
		const home = await temporaryHome("hooty-cli-");
		t.after(() => rm(home, { recursive: true, force: true }));
		const env = { ...envWithHome(home), HOOTY_APP_VERSION: "0.0.6" };
		const run = async (...args: string[]) =>
			(await promisify(execFile)(process.execPath, [...COMMAND, ...args], { env })).stdout;
		const previous = join(home, ".config/pi/server/work");
		await mkdir(previous, { recursive: true });
		const config = join(previous, "pi.json");
		await writeFile(config, '{"port":8799}');
		assert.deepEqual((await run("--version")).trim().split("\n"), ["Hooty 0.0.6", `Engine ${version()}`]);
		const help = await run("--help");
		assert.match(help, /hooty .*--instance/);
		assert.match(await run("bot", "--help"), /task stop ID --request-id/);
		for (const args of [
			["bot", "create", "--stdin"],
			["bot", "run", "--new", "--request-id", "one", "--request-id", "two", "--stdin"],
			["room", "send", "--room", "private-text", "--person", "owner"],
			["task", "stop", "task-1"],
			["bot", "list", "--profile", "../work"],
		]) {
			await assert.rejects(run(...args, "--json"), (error: { code: number; stdout: string; stderr: string }) => {
				assert.equal(error.code, 1);
				assert.equal(JSON.parse(error.stdout).error.code, "invalid_argument");
				assert.doesNotMatch(error.stdout + error.stderr, /private-text/);
				return true;
			});
		}
		assert.doesNotMatch(help, /pi-roam|--pi\b|migrat/i);
		assert.deepEqual(JSON.parse(await run("list", "--json")).pis, []);
		const paths = JSON.parse(await run("paths", "--instance", "work", "--json"));
		assert.equal(paths.config, join(home, ".config/hooty/server/work"));
		assert.equal(paths.data, join(home, "Library/Application Support/Hooty/instances/work"));
		const made = await run(
			"--instance",
			"work",
			"plugin",
			"new",
			join(home, "sample"),
			"--name",
			"example.sample",
			"--description",
			"Sample",
		);
		assert.match(made, /hooty --instance work plugin install /);
		await assert.rejects(run("migrate", "--dry-run"), { code: 2 });
		await assert.rejects(run("paths", "--dir", previous), { code: 2 });
		await assert.rejects(run("paths", "--instance", "../work"), { code: 2 });
		assert.equal(await readFile(config, "utf8"), '{"port":8799}');
	},
);

it(
	"keeps the instance across a supervised start but out of commands run by the server and worker",
	{ skip: process.platform !== "darwin" },
	async (t) => {
		const home = await temporaryHome("h-cli-");
		const env = { ...envWithHome(home), HOOTY_APP_VERSION: "test" };
		const run = async (...args: string[]) =>
			promisify(execFile)(process.execPath, [...COMMAND, "--instance", "work", ...args], { env });
		const { config, data } = JSON.parse((await run("paths", "--json")).stdout);
		t.after(async () => {
			await run("stop");
			await rm(home, { recursive: true, force: true });
		});
		const plugins = join(config, "plugins");
		await cp(PROBE, join(plugins, "probe"), { recursive: true });
		for (const facet of ["server", "worker"]) {
			const runtime = facet === "server" ? "ServerRuntime" : "WorkerRuntime";
			await writeFile(
				await pluginFile(plugins, "test-launch", `${facet}.ts`),
				`import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { contribute, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { ${runtime} } from "@earendil-works/pi-roam/v1/${facet}";

export default defineFacet((host) => {
	contribute(host, plugin("test-launch").id("paths"), (self) => {
		const cli = self.registry(${runtime}).value.hootyCommand;
		const paths = JSON.parse(execFileSync(process.execPath, ${JSON.stringify([...COMMAND, "paths", "--json"])}, {encoding:"utf8"}));
		writeFileSync(${JSON.stringify(join(home, facet))}, JSON.stringify({cli, config:paths.config}));
	});
});
`,
			);
		}
		await run("start");
		await assert.rejects(run("bot", "list", "--json"), { code: 1, stdout: /unauthenticated/ });
		await assert.rejects(run("start", "--public-host", "demo.invalid"), {
			code: 1,
			stderr: /hooty --instance work restart/,
		});
		const started = await askServer(data, { kind: "command", name: "probe.start" }, 60_000);
		assert.ok(started.kind === "answered" && started.answer.kind === "answer", JSON.stringify(started));
		for (const facet of ["server", "worker"]) {
			assert.deepEqual(
				JSON.parse(await readFile(join(home, facet), "utf8")),
				{
					cli: "hooty --instance work",
					config: join(home, ".config/pi/server/default"),
				},
				facet,
			);
		}
	},
);
