import { spawn } from "node:child_process";
import type { Intent } from "../contract.ts";
import type { SurfacePort } from "./surface.ts";
// 截图和大窗口的控件树都走这条通道，上限与签名程序一致。
const maxReply = 1048577;
// Private, single-request line channel for self tests and signed relays.
export function endpoint(binary: string, args: string[]) {
	const child = spawn(binary, args, {
		env: { LANG: "en_US.UTF-8" },
		stdio: "pipe",
	});
	child.stderr.resume();
	let closed = false,
		buffer = Buffer.alloc(0);
	const decode = new TextDecoder("utf-8", { fatal: true });
	let wait:
		| {
				resolve: (value: unknown) => void;
				reject: (error: Error) => void;
				timer: NodeJS.Timeout;
		  }
		| undefined;
	function close() {
		if (closed) return;
		closed = true;
		if (wait) {
			clearTimeout(wait.timer);
			wait.reject(Error("connection lost"));
			wait = undefined;
		}
		child.stdin.end();
		if (child.exitCode === null && child.signalCode === null) {
			const reap = setTimeout(() => child.kill("SIGTERM"), 1500).unref();
			child.once("exit", () => clearTimeout(reap));
		}
	}
	for (const actor of [child, child.stdin, child.stdout, child.stderr])
		actor.once("error", close);
	// A process may exit before the final stdout event has been delivered.
	// Drain a terminal denial/expiry response before closing the request.
	child.stdout.once("end", close);
	child.once("close", close);
	child.stdout.on("data", (part: Buffer) => {
		if (!wait || buffer.length + part.length > maxReply) return close();
		buffer = Buffer.concat([buffer, part]);
		const n = buffer.indexOf(10);
		if (n === -1) return;
		if (n !== buffer.length - 1) return close();
		try {
			const data = JSON.parse(decode.decode(buffer));
			buffer = Buffer.alloc(0);
			clearTimeout(wait.timer);
			const { resolve } = wait;
			wait = undefined;
			resolve(data);
		} catch {
			close();
		}
	});
	return {
		get closed() {
			return closed;
		},
		close,
		send(
			cmd:
				| Parameters<SurfacePort["send"]>[0]
				| { op: "discover"; intent: Intent; query?: string; owner: string }
				| { op: "connect" | "inspect" | "preflight"; slot: string }
				| { op: "authorize"; slot: string; reason: string },
		) {
			return new Promise((resolve, reject) => {
				if (wait || closed) return reject(Error("not ready"));
				const frame = JSON.stringify(cmd);
				if (
					Buffer.byteLength(frame) >
					(cmd.op === "authorize"
						? 1200
						: cmd.op === "preflight" ||
								cmd.op === "connect" ||
								cmd.op === "inspect"
							? 512
							: cmd.op === "act"
								? 262144
								: 8192)
				) {
					close();
					return reject(Error("oversized request"));
				}
				wait = {
					resolve,
					reject,
					timer: setTimeout(
						close,
						cmd.op === "authorize"
							? 135000
							: cmd.op === "act"
								? 130000
								: "snapshot" in cmd
									? 42000
								: cmd.op === "discover" ||
										cmd.op === "connect" ||
										cmd.op === "inspect"
									? 16000
									: 10000,
					),
				};
				child.stdin.write(frame + "\n");
			});
		},
	};
}
