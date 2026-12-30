// 从待测运行包的 node_modules 加载客户端和 daemon，避免误用构建机的程序。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { binary, local, verifyVersion, version } from "./daemons.mjs";

const dir = join(process.cwd(), "node_modules/@earendil-works/pi-env");
const { Connection, localDaemon, openHttp, nodePlatform } = await import(
	pathToFileURL(join(dir, "dist/index.js")).href
);
const daemon = localDaemon();

it("随包客户端在本机架构上实际启动修复版，协议仍为 1", async (t) => {
	assert.equal(
		realpathSync(daemon),
		realpathSync(join(dir, "bin", `pi-env-${local}`, binary(local))),
	);
	verifyVersion(daemon);
	const session = new Connection({ command: [daemon] });
	t.after(() => session.close());
	const info = await session.info();
	assert.equal(info.version, version);
	assert.equal(info.protocol, 1);
	assert.deepEqual(nodePlatform(info), {
		platform: process.platform,
		arch: process.arch,
	});
});

// 服务端一直保留未完成的请求。只有客户端释放连接才会出现 close。
async function endpoint(t) {
	const closed = [];
	const server = createServer((request, response) => {
		if (request.url === "/ok") return response.end("ok");
		closed.push(
			new Promise((resolve) => request.socket.once("close", resolve)),
		);
		if (request.url === "/body") response.write("partial");
	});
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return { server, closed, url: `http://127.0.0.1:${server.address().port}` };
}

async function open(t) {
	const session = new Connection({ command: [daemon] });
	t.after(() => session.close());
	const http = await openHttp(session);
	t.after(() => {
		http.close();
		return http.ended;
	});
	return http;
}

it("两轮占满全部 64 个名额，取消后对端观察到关闭且下一个请求成功", async (t) => {
	const { url, closed } = await endpoint(t);
	const http = await open(t);
	for (let round = 1; round <= 2; round++) {
		const requests = Array.from({ length: 64 }, () => new AbortController());
		const responses = await Promise.all(
			requests.map(({ signal }) => http.fetch(`${url}/body`, { signal })),
		);
		assert.equal(closed.length, 64 * round);
		const queued = http.fetch(`${url}/ok`);
		requests[0].abort();
		assert.equal(await (await queued).text(), "ok");
		await Promise.all(
			responses.slice(1).map((response) => response.body.cancel()),
		);
		await Promise.all(closed);
	}
});

it("丢弃未读响应后回收 socket，程序仍能处理请求", async (t) => {
	const { url, closed } = await endpoint(t);
	const http = await open(t);
	const ref = await (async () => {
		const response = await http.fetch(`${url}/body`);
		assert.equal(response.status, 200);
		return new WeakRef(response);
	})();
	do {
		await setImmediate(undefined, { signal: t.signal });
		global.gc();
	} while (ref.deref() !== undefined);
	await closed[0];
	assert.equal(await (await http.fetch(`${url}/ok`)).text(), "ok");
});

it("原生 timeoutMs 到期与关闭程序都会释放尚未收到响应头的连接", async (t) => {
	const { server, url, closed } = await endpoint(t);
	// fetch 接口不传 timeoutMs，直接对 http 模式发送协议请求。
	const http = new Connection({
		transport: async (token, events) => {
			const child = spawn(daemon, ["http", "--token", token], {
				windowsHide: true,
			});
			const exited = once(child, "close");
			child.stdout.on("data", events.data);
			child.stderr.on("data", (chunk) => events.log(chunk.toString()));
			child.on("exit", () => events.end("pi-env http exited"));
			return {
				write: (data) => child.stdin.write(data),
				close: async () => {
					child.stdin.end();
					await exited;
				},
			};
		},
	});
	t.after(() => http.close());
	const request = { method: "GET", url, headers: [] };
	await assert.rejects(http.request("http", { ...request, timeoutMs: 500 }), {
		code: "ETIMEDOUT",
	});
	assert.equal(closed.length, 1);
	await closed[0];
	const received = once(server, "request", { signal: t.signal });
	const pending = assert.rejects(http.request("http", request), {
		code: "unknown",
		message: "Connection closed",
	});
	await received;
	await http.close();
	await pending;
	await closed[1];
});

it("身份被替换后让位，409 提示新增机器，429 等待后恢复，401 刷新认证", async (t) => {
	const state = mkdtempSync(join(tmpdir(), "hooty-agent-"));
	const relay = new WebSocketServer({ noServer: true });
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const gateway = `http://127.0.0.1:${server.address().port}`;
	const save = (name, value) =>
		writeFileSync(join(state, name), JSON.stringify(value), { mode: 0o600 });
	save("agent.json", {
		gateway,
		name: "test",
		serverId: "copy",
		principalId: "owner",
		organizationId: "test",
	});
	save("credentials.json", {
		access_token: "first",
		refresh_token: "renew",
		expires_at: Date.now() + 3600000,
	});
	const status = () =>
		JSON.parse(readFileSync(join(state, "status.json"), "utf8"));
	const upgrade = async (replace, token = "first") => {
		const [request, socket, head] = await once(server, "upgrade", {
			signal: t.signal,
		});
		const url = new URL(request.url, gateway);
		assert.equal(url.pathname, "/v1/servers/copy/connect");
		assert.equal(url.searchParams.get("replace"), replace);
		assert.equal(request.headers.authorization, `Bearer ${token}`);
		assert.equal(
			request.headers["sec-websocket-protocol"],
			"pi-server.host.v5",
		);
		return {
			accept: () =>
				new Promise((resolve) =>
					relay.handleUpgrade(request, socket, head, resolve),
				),
			refuse: (reason, headers = "") =>
				socket.end(
					`HTTP/1.1 ${reason}\r\n${headers}Content-Length: 0\r\nConnection: close\r\n\r\n`,
				),
		};
	};
	const child = spawn(daemon, ["agent", "--state", state], {
		env: { ...process.env, HOME: state, PI_ENV_AGENT_TIME_SCALE: "0.05" },
		stdio: ["ignore", "ignore", "inherit"],
		windowsHide: true,
	});
	const exited = once(child, "exit");
	t.after(async () => {
		child.kill();
		await exited;
		for (const client of relay.clients) client.terminate();
		relay.close();
		server.closeAllConnections();
		server.close();
		rmSync(state, { recursive: true, force: true });
	});
	const host = await (await upgrade("1")).accept();
	host.close(1012, "Server host replaced");
	const replaced = await upgrade(null);
	const log = () => readFileSync(join(state, "agent.log"), "utf8");
	assert.match(log(), /Add machine/);
	replaced.refuse("409 Conflict", "Retry-After: 20\r\n");
	// 握手开始时状态就变为 connecting，提示只在退避期间可见。
	const waiting = upgrade(null);
	while (status().relay !== "retrying")
		await setImmediate(undefined, { signal: t.signal });
	assert.match(
		status().error,
		/Add machine, not Re-enroll.*pi-env install --code CODE.*409/,
	);
	const occupied = await waiting;
	const started = performance.now();
	occupied.refuse("429 Too Many Requests", "Retry-After: 20\r\n");
	const next = await upgrade(null);
	assert.ok(performance.now() - started >= 1000);
	assert.match(log(), /429:/);
	const recovered = await next.accept();
	recovered.terminate();
	const retry = await upgrade("1");
	retry.refuse("401 Unauthorized");
	const [refresh, response] = await once(server, "request", {
		signal: t.signal,
	});
	assert.equal(refresh.url, "/v1/oauth/token");
	let body = "";
	for await (const chunk of refresh) body += chunk;
	const form = new URLSearchParams(body);
	assert.equal(form.get("grant_type"), "refresh_token");
	assert.equal(form.get("refresh_token"), "renew");
	response.end(JSON.stringify({ access_token: "second", expires_in: 3600 }));
	const final = await (await upgrade("1", "second")).accept();
	final.ping();
	await once(final, "pong", { signal: t.signal });
	// 中继还在文本控制通道发送心跳，WebSocket 自身的 pong 不能验证它。
	final.send(JSON.stringify({ version: 2, type: "ping" }));
	const [reply, isBinary] = await once(final, "message", { signal: t.signal });
	assert.equal(isBinary, false);
	assert.deepEqual(JSON.parse(reply.toString()), { version: 2, type: "pong" });
	assert.equal(status().relay, "connected");
});
