import {
	copyFileSync,
	cpSync,
	mkdirSync,
	writeFileSync,
	chmodSync,
	mkdtempSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { bridgePath } from "../host/bridge.ts";
export const plugin = join(import.meta.dirname, "..");
export function install(dir: string) {
	copyFileSync(join(plugin, ".build/debug/ComputerBridge"), bridgePath(dir));
	chmodSync(bridgePath(dir), 0o700);
	return dir;
}
export function temporary(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "computer-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return install(dir);
}

// Legacy pilot names exist only inside a throwaway regression plugin. No
// setting, command line or environment variable enables them in the plugin.
const legacyVerbs = [
	"discover",
	"launch",
	"editor",
	"fill",
	"status",
	"windows",
	"observe",
	"capture",
	"act",
	"request_user",
];
export const pilotFixture = (t: Pick<TestContext, "after">) =>
	legacyFixture(t, ["pilot", "status", "request_user"]);
export function legacyFixture(
	t: Pick<TestContext, "after">,
	verbs = legacyVerbs,
) {
	const root = join(plugin, ".artifacts");
	mkdirSync(root, { recursive: true });
	const stage = mkdtempSync(join(root, "legacy."));
	t.after(() => {
		rmSync(stage, { recursive: true, force: true });
	});
	for (const name of [
		"package.json",
		"plugin.json",
		"plugin.ts",
		"contract.ts",
		"server.ts",
		"worker.ts",
		"web.tsx",
		"host",
	])
		cpSync(join(plugin, name), join(stage, name), { recursive: true });
	writeFileSync(
		join(stage, "verbs.ts"),
		`export const verbs=${JSON.stringify(verbs)} as const;`,
	);
	return stage;
}
