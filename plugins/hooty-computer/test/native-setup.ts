import type { Authorize } from "../host/access.ts";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Desk } from "../host/desk.ts";
import { signedInventory, type NativeProfile } from "../host/sealed.ts";
import { plugin } from "./setup.ts";
export function nativePilot(profile: NativeProfile = "native") {
	const root = realpathSync(join(plugin, ".artifacts")) + "/";
	const bundle = realpathSync(
		readFileSync(join(root, `current-${profile}.path`), "utf8").trim(),
	);
	const paths = {
		native: /^native\.[a-zA-Z0-9_]{8}\/Hooty Native Pilot\.app$/,
		access: /^access\.[a-zA-Z0-9_]{8}\/Hooty Access Pilot\.app$/,
		consent: /^consent\.[a-zA-Z0-9_]{8}\/Hooty Consent Pilot\.app$/,
	};
	if (
		!bundle.startsWith(root) ||
		!paths[profile].test(bundle.slice(root.length))
	)
		throw Error("unexpected native pilot path");
	return signedInventory(bundle, profile);
}
// Only a local test command can select the host. Never fall back to another
// host or a previously approved build if the selected one isn't present.
export function permissionPilot() {
	const profile = process.env.HOOTY_PERMISSION_PROFILE;
	if (profile !== "consent" && profile !== "access")
		throw Error("missing native permission profile");
	return nativePilot(profile);
}
// Only the fixture assertions know the test labels; the broker and the
// agent routine use the opaque grant table and returned controls.
export function registerPilot(desk: Desk, simulated: Authorize) {
	const apps = nativePilot().register(desk, simulated);
	const form = apps.find((a) => a.name === "随机表单"),
		editor = apps.find((a) => a.name === "离线编辑器");
	if (!form || !editor) throw Error("incomplete test inventory");
	return { form: form.app, editor: editor.app };
}
