// Hooty：转发测试里“用户自己的网站”，单独一个进程（Pi 自己进程里的端口从不转发）。
// `startProgram` 启动它，`/echo` 答收到了什么（还设一个 cookie），`/big` 1 MiB，`/redirect` 跳到自己的地址，
// `/events` 一直开着的 SSE，`/ws` 原样送回 WebSocket 消息。
// 直接运行本文件就是那个网站：端口在第一个参数（0：随便一个），听好以后用进程间消息说出来。

import { fork } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

/** 一个在 `localhost` 的端口上听着的网站。 */
export type Program = { readonly port: number; readonly pid: number; close(): Promise<void> };

/** 启动网站，在 `port`（默认随便一个）上听，文件夹是 `cwd`：同一个端口上文件夹不同就算另一个程序。 */
export async function startProgram(options: { readonly port?: number; readonly cwd?: string } = {}): Promise<Program> {
	const child = fork(fileURLToPath(import.meta.url), [String(options.port ?? 0)], {
		execArgv: [],
		...(options.cwd === undefined ? {} : { cwd: options.cwd }),
	});
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	const port = await new Promise<number>((resolve, reject) => {
		child.once("message", (message) => resolve(Number(message)));
		child.once("exit", (code) => reject(new Error(`test: the program ended with ${code}`)));
	});
	return {
		port,
		pid: child.pid!,
		close: async () => {
			child.kill("SIGKILL");
			await exited;
		},
	};
}

function serve(port: number): void {
	const server: Server = createServer((request, response) => {
		const parts: Buffer[] = [];
		request.on("data", (chunk: Buffer) => parts.push(chunk));
		request.on("end", () => {
			if (request.url === "/big") return void response.end(Buffer.alloc(1024 * 1024, 120));
			if (request.url === "/redirect") {
				const { port: own } = server.address() as AddressInfo;
				return void response.writeHead(302, { location: `http://localhost:${own}/next?a=1` }).end();
			}
			if (request.url === "/events") {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return void response.write("data: 1\n\n");
			}
			const header = (name: string) => request.headers[name] ?? null;
			response.writeHead(200, {
				"content-type": "application/json",
				"set-cookie": "app=2; Path=/",
				"x-radius-admit": "forged",
				"x-radius-unserved": "1",
			});
			response.end(
				JSON.stringify({
					method: request.method,
					path: request.url,
					host: header("host"),
					origin: header("origin"),
					cookie: header("cookie"),
					forwardedHost: header("x-forwarded-host"),
					forwardedProto: header("x-forwarded-proto"),
					forwardedFor: header("x-forwarded-for"),
					mark: header("x-pi-radius-principal"),
					bytes: Buffer.concat(parts).byteLength,
				}),
			);
		});
	});
	const sockets = new WebSocketServer({ server, path: "/ws" });
	sockets.on("connection", (socket) => socket.on("message", (data, binary) => socket.send(data, { binary })));
	server.listen(port, "localhost", () => process.send?.((server.address() as AddressInfo).port));
	// 测试进程没了就跟着结束。
	process.once("disconnect", () => process.exit());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve(Number(process.argv[2]));
