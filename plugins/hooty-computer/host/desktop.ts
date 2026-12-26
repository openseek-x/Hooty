import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { directory, type Transport } from "./catalog.ts";
import type { Desk } from "./desk.ts";
import { endpoint } from "./surface-pipe.ts";

// The symbol only transfers ownership of an inherited socket. There is no
// env/path/CLI fallback. It's not an authority: independently verify the
// signed executable and the native endpoint verifies the actual process.
export function takeDesktop(): Socket | undefined {
	if (process.platform !== "darwin") return;
	const slot = Symbol.for("com.hooty.app.computer.witness");
	const claim = Object.getOwnPropertyDescriptor(process, slot)?.value;
	if (typeof claim !== "function") return;
	const socket: unknown = claim();
	if (socket instanceof Socket && !socket.destroyed) return socket;
}
interface Registration {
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
function verifySignature(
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
function pinned(r: Registration) {
	const bundle = join(r.application, "Contents/Helpers/Hooty Computer.app");
	const binary = join(bundle, "Contents/MacOS/ComputerBridge");
	if (realpathSync.native(binary) !== binary) throw Error("indirect host");
	verifySignature(process.execPath, r.id + ".node", r.team);
	verifySignature(bundle, r.id + ".computer", r.team, r.hash);
	const identity = lstatSync(binary, { bigint: true });
	if (!identity.isFile() || (identity.mode & 0o022n) !== 0n)
		throw Error("unsafe computer host");
	return {
		binary,
		verify() {
			const current = lstatSync(binary, { bigint: true });
			if (
				realpathSync.native(binary) !== binary ||
				current.dev !== identity.dev ||
				current.ino !== identity.ino ||
				current.ctimeNs !== identity.ctimeNs
			)
				throw Error("host changed");
		},
	};
}
export function witness(socket: Socket, disconnect: () => void): Transport {
	type Ready = Registration & ReturnType<typeof pinned>;
	const hello = Promise.withResolvers<Ready | undefined>();
	const connections = new Set<ReturnType<typeof endpoint>>();
	let active: Ready | undefined,
		bytes = Buffer.alloc(0),
		closed = false;
	const timer = setTimeout(close, 20000).unref();
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		socket.destroy();
		hello.resolve(undefined);
		disconnect();
		for (const pipe of connections) pipe.close();
		connections.clear();
	}
	socket.once("error", close).once("end", close).once("close", close);
	socket.on("data", (part: Buffer) => {
		if (active || closed || bytes.length + part.length > 8192) return close();
		bytes = Buffer.concat([bytes, part]);
		const newline = bytes.indexOf(10);
		if (newline < 0) return;
		if (newline !== bytes.length - 1) return close();
		try {
			const r: unknown = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(bytes),
			);
			if (!registration(r)) return close();
			active = { ...r, ...pinned(r) };
			bytes = Buffer.alloc(0);
			clearTimeout(timer);
			hello.resolve(active);
		} catch {
			close();
		}
	});
	socket.write(String(process.pid) + "\n");
	socket.resume();
	function verify() {
		if (closed || socket.destroyed || !active)
			throw Error("no desktop witness");
		active.verify();
	}
	return {
		verify,
		async ready() {
			await hello.promise;
		},
		dispose: close,
		async open() {
			const ready = await hello.promise;
			if (!ready) throw Error("missing signed host");
			verify();
			for (const old of connections) if (old.closed) connections.delete(old);
			if (connections.size) throw Error("busy");
			const pipe = endpoint(ready.binary, [
				"--desktop-relay",
				ready.slot,
				ready.pid,
			]);
			connections.add(pipe);
			return pipe;
		},
	};
}
export function bindDesktop(
	socket: Socket | undefined,
	desk: Desk,
	dataDir: string,
	person: () => string | undefined,
) {
	if (!socket) return;
	const source = witness(socket, () => desk.revoke());
	try {
		desk.bindDirectory(
			directory(source, () => {
				const id = person();
				return id
					? createHash("sha256")
							.update(JSON.stringify([dataDir, id]))
							.digest("hex")
					: "";
			}),
		);
	} catch {
		source.dispose();
	}
}
