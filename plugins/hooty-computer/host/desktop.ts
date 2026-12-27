import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { directory, type Transport } from "./catalog.ts";
import type { Desk } from "./desk.ts";
import { maxApps } from "./live.ts";
import {
	inventoryOnly,
	type Registration,
	registration,
	verifySignature,
} from "./identity.ts";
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
export { registration } from "./identity.ts";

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
		inventoryOnly,
		async ready() {
			await hello.promise;
		},
		dispose: close,
		async open() {
			const ready = await hello.promise;
			if (!ready) throw Error("missing signed host");
			verify();
			for (const old of connections) if (old.closed) connections.delete(old);
			// 每个已授权的应用占一条，另留一条给查找。
			if (connections.size > maxApps) throw Error("busy");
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
