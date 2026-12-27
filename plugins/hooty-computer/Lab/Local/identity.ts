// 本机开发版的策略，由 Lab/Local/build.sh 放进独立构建，替换发行版策略；不随发行包分发。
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
		r.id === "com.hooty.app.local" &&
		r.team === "LOCALBUILD" &&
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
	if (team !== "LOCALBUILD") throw Error("unexpected local build tag");
	const spec = `certificate leaf = H"@LOCAL_CERTIFICATE@" and identifier "${id}"${hash ? ` and cdhash H"${hash}"` : ""}`;
	const result = spawnSync(
		"/usr/bin/codesign",
		["--verify", "--strict", `-R=${spec}`, path],
		{ timeout: 8000, stdio: "ignore", env: { PATH: "/usr/bin:/bin" } },
	);
	if (result.status !== 0) throw Error("unverified computer host");
}
