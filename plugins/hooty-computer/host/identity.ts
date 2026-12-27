// The shipping policy. Only an Apple Developer ID Application chain is valid.
import { spawnSync } from "node:child_process";
export const inventoryOnly = false;
export interface Registration {
	application: string;
	id: string;
	team: string;
	hash: string;
	slot: string;
	pid: string;
}
export function registration(x: unknown): x is Registration {
	if (
		!x ||
		typeof x !== "object" ||
		Array.isArray(x) ||
		Object.keys(x).sort().join() !== "application,hash,id,pid,slot,team" ||
		Object.values(x).some((v) => typeof v !== "string")
	)
		return false;
	const r = x as Registration;
	return (
		["com.hooty.app", "com.hooty.app.dev"].includes(r.id) &&
		/^[A-Z0-9]{10}$/.test(r.team) &&
		/^[0-9a-f]{40}$/.test(r.hash) &&
		/^[1-9]\d{0,8}$/.test(r.pid) &&
		Number(r.pid) > 1 &&
		/^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/.test(r.slot) &&
		r.application.startsWith("/") &&
		r.application.endsWith(".app") &&
		!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(r.application) &&
		!r.application.split("/").some((x) => x === ".." || x === ".")
	);
}
export function verifySignature(
	path: string,
	id: string,
	team: string,
	hash?: string,
) {
	const spec = `anchor apple generic and identifier "${id}" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"${hash ? ` and cdhash H"${hash}"` : ""}`;
	const result = spawnSync(
		"/usr/bin/codesign",
		["--verify", "--strict", `-R=${spec}`, path],
		{ timeout: 8000, stdio: "ignore", env: { PATH: "/usr/bin:/bin" } },
	);
	if (result.status !== 0) throw Error("unverified computer host");
}
