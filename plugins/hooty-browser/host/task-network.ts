// Chromium's page-scoped URL patterns alone miss redirected subresources, service workers, popups and DNS aliases.
// Task profiles use one local, TCP-only SOCKS5 listener. Resolve each new connection once and connect by the checked
// numeric address. TLS (including certificate verification) stays between Chromium and the destination.
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { createConnection, createServer, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import { isPrivateHost } from "./policy.ts";

// Some macOS VPNs answer public DNS with synthetic addresses. Never exempt the whole benchmarking range:
// only an actual domain on a web port, and only when the OS routes this synthetic address through the matching
// local tunnel. The tunnel is then responsible for upstream DNS policy. Literal IPs and the tunnel itself stay denied.
async function viaSystemTunnel(
	host: string,
	address: string,
	port: number,
): Promise<boolean> {
	if (
		process.platform !== "darwin" ||
		![80, 443].includes(port) ||
		isIP(host) ||
		!/^[a-z0-9.-]+\.[a-z]{2,}\.?$/i.test(host)
	)
		return false;
	if (!/^198\.18\./.test(address) || /^198\.18\.0\.[0-3]$/.test(address))
		return false;
	const adapters = networkInterfaces();
	const match = Object.keys(adapters).find(
		(name) =>
			/^utun\d+$/.test(name) &&
			adapters[name]?.some((ip) => ip.cidr === "198.18.0.1/30"),
	);
	if (!match) return false;
	const result = await promisify(execFile)(
		"/sbin/route",
		["-n", "get", address],
		{ timeout: 1500 },
	);
	return /interface:\s*(\S+)/.exec(result.stdout)?.[1] === match;
}

export async function publicAddress(
	host: string,
	port: number,
): Promise<string | undefined> {
	if (isPrivateHost(host) || (!isIP(host) && !host.includes("."))) return;
	const addresses = await lookup(host, { all: true, verbatim: false });
	for (const { address } of addresses) {
		if (isPrivateHost(address) && !(await viaSystemTunnel(host, address, port)))
			return;
	}
	return addresses[0]?.address;
}

// Read just the handshake; leave all application bytes on the stream for pipe().
async function read(socket: Socket, size: number): Promise<Buffer> {
	if (!size) throw new Error("empty address");
	while (!socket.destroyed && !socket.readableEnded) {
		const data = socket.read(size) as Buffer | null;
		if (data !== null) {
			if (data.length !== size) break;
			return data;
		}
		await once(socket, "readable");
	}
	throw new Error("incomplete request");
}

async function tunnel(client: Socket) {
	const [version, n] = await read(client, 2);
	if (version !== 5 || !(await read(client, n)).includes(0))
		return client.destroy();
	client.write(Buffer.from([5, 0]));
	const [v, command, reserved, type] = await read(client, 4);
	if (v !== 5 || command !== 1 || reserved !== 0) return client.destroy();
	let host: string;
	if (type === 3)
		host = (await read(client, (await read(client, 1))[0])).toString("utf8");
	else if (type === 1) host = (await read(client, 4)).join(".");
	else if (type === 4) {
		const bytes = await read(client, 16);
		host = Array.from({ length: 8 }, (_, i) =>
			bytes.readUInt16BE(i * 2).toString(16),
		).join(":");
	} else return client.destroy();
	const port = (await read(client, 2)).readUInt16BE();
	const address = await publicAddress(host, port);
	if (!address || !port)
		return client.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
	if (client.destroyed) return;
	const peer = createConnection({ host: address, port });
	client.once("close", () => peer.destroy());
	peer.on("error", () => client.destroy());
	peer.once("close", () => client.destroy());
	await once(peer, "connect");
	client.setTimeout(0);
	client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
	client.pipe(peer).pipe(client);
}

export async function taskNetwork() {
	const clients = new Set<Socket>();
	const server = createServer((client) => {
		clients.add(client);
		client.once("close", () => clients.delete(client));
		client.on("error", () => client.destroy());
		client.setTimeout(15000, () => client.destroy());
		void tunnel(client).catch(() => client.destroy());
	});
	server.maxConnections = 256;
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("browser: could not bind task network");
	return {
		port: address.port,
		close() {
			server.close();
			for (const client of clients) client.destroy();
		},
	};
}
