// Test-only provisioning. The inventory and the executables are chosen by
// this runner, not by the model. Both programs can target only their own PID.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { Authorize } from "../host/access.ts";
import type { Desk } from "../host/desk.ts";
import { endpoint } from "../host/surface-pipe.ts";
import { plugin } from "./setup.ts";

export function upstreamEditor() {
	const dir = realpathSync(process.env.HOOTY_LOCAL_SURFACE ?? "");
	const root = realpathSync(join(plugin, ".artifacts")) + "/";
	if (
		!dir.startsWith(root) ||
		!/^surface\.[a-zA-Z0-9]{6}$/.test(dir.slice(root.length))
	)
		throw Error("unexpected scratch directory");
	const bundle = join(dir, "Surface Test.app");
	execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", bundle]);
	return endpoint(join(bundle, "Contents/MacOS/Boop"), []);
}

export function provision(desk: Desk, simulated: Authorize) {
	const form = desk.registerNative(
		"随机表单",
		() =>
			endpoint(join(plugin, ".build/debug/ComputerLab"), ["surface-service"]),
		undefined,
		simulated,
	);
	const editor = desk.registerNative(
		"离线编辑器",
		() =>
			endpoint(join(plugin, ".build/debug/ComputerLab"), [
				"labelled-editor-service",
			]),
		undefined,
		simulated,
	);
	return { form, editor };
}
