// Preview-only policy, placed in a new isolated payload in place of (not in
// addition to) the distribution policy. This key and path are build constants.
import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const app = "@PREVIEW_APP@";
const publicKey = "@PREVIEW_KEY@";
const id = "local.hooty.preview2";
const helper = join(app, "Contents/Helpers/Hooty Computer.app");
// Preview 2 only lists windows outside the CLI server. Preview 3 also has
// a different *native* host: no launch and one signed-in empty document.
// Preview 4 does not even have a server exception. The helper independently
// refuses a connect request and terminates after a single bound inspection.
const auditTrial = false;
const fillTrial = false;
export const inventoryOnly =
	auditTrial ||
	!(
		process.argv.length === 3 &&
		(fillTrial
			? process.argv[2] === "fill"
			: process.connected && process.argv[2] === "server")
	);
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
		r.id === id &&
		r.application === app &&
		r.team === "LOCALTRIAL" &&
		/^[a-f0-9]{40}$/.test(r.hash) &&
		/^[1-9]\d{0,8}$/.test(r.pid) &&
		Number(r.pid) > 1 &&
		/^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/.test(r.slot)
	);
}
const options = {
	timeout: 8000,
	env: { PATH: "/usr/bin:/bin" },
	encoding: "utf8" as const,
};
function identity(path: string, expected: string) {
	if (realpathSync.native(path) !== path) throw Error("indirect preview");
	const info = spawnSync("/usr/bin/codesign", ["-dvvv", path], options);
	const hash = /^CDHash=([a-f0-9]{40})$/m.exec(info.stderr)?.[1];
	if (
		info.status !== 0 ||
		!hash ||
		!info.stderr.split("\n").includes(`Identifier=${expected}`) ||
		!/^Signature=adhoc$/m.test(info.stderr) ||
		!/^CodeDirectory .*flags=.*\bruntime\b/m.test(info.stderr)
	)
		throw Error("wrong preview identity");
	return hash;
}
export function verifySignature(
	path: string,
	identifier: string,
	tag: string,
	hash?: string,
) {
	const node = process.execPath;
	const binary =
		path === node && identifier === `${id}.node` && hash === undefined;
	if (
		tag !== "LOCALTRIAL" ||
		(!binary && (path !== helper || identifier !== `${id}.computer` || !hash))
	)
		throw Error("wrong preview role");
	const parent = identity(app, id),
		engine = identity(node, `${id}.node`),
		broker = identity(helper, `${id}.computer`);
	const proof = join(dirname(app), "Hooty Preview.binding");
	const stat = lstatSync(proof);
	if (
		!stat.isFile() ||
		stat.size !== 64 ||
		stat.nlink !== 1 ||
		stat.uid !== process.getuid?.() ||
		(stat.mode & 0o077) !== 0
	)
		throw Error("no build binding");
	const key = createPublicKey({
		key: {
			kty: "OKP",
			crv: "Ed25519",
			x: Buffer.from(publicKey, "base64").toString("base64url"),
		},
		format: "jwk",
	});
	if (
		!verify(
			null,
			Buffer.from(`HootyPreview-v1:${parent}:${engine}:${broker}`),
			key,
			readFileSync(proof),
		) ||
		(hash !== undefined && hash !== broker)
	)
		throw Error("unmatched build");
	const spec = `identifier "${identifier}" and cdhash H"${binary ? engine : broker}"`;
	if (
		spawnSync(
			"/usr/bin/codesign",
			["--verify", "--strict", `-R=${spec}`, path],
			options,
		).status !== 0
	)
		throw Error("unverified preview");

	// Diagnostic only: the isolated CLI test checks this marker *after* a
	// normal start and stop. Neither side ever accepts it as authority.
	const home = process.env.HOME;
	if (
		!binary &&
		process.connected &&
		process.argv.length === 3 &&
		process.argv[2] === "server" &&
		home &&
		/^\/private\/tmp\/hp-[0-9A-F]{8}-[0-9A-F]{3}$/.test(home)
	) {
		writeFileSync(join(home, "preview-linked"), "linked", {
			mode: 0o600,
			flag: "wx",
		});
	}
}
