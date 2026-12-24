// Hooty：哪些端口可以有网址，端口后面是哪个程序（`forward-ports.ts`）。这台电脑上的真进程认一遍；
// Linux 的 `/proc` 用照着真的样子做的文件夹认；刚认过、进程都还在的不再认。

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { forwardable, listenersByProc, type PortProgram, PortPrograms, programOn } from "../forward-ports.ts";
import { startProgram } from "./forward-program.ts";

describe("可以有网址的端口", () => {
	it("网页的可以，系统的和数据库、远程登录、调试接口的不行", () => {
		for (const port of [80, 443, 1024, 3000, 5173, 8080, 65535]) assert.ok(forwardable(port), String(port));
		for (const port of [0, 22, 81, 1023, 3306, 5432, 6379, 9229, 27017, 65536])
			assert.ok(!forwardable(port), String(port));
	});
});

describe("端口后面的程序", () => {
	it("认得出是哪个，同一个网站重启后还是它，没有了就说没有", async () => {
		const cwd = await realpath(tmpdir());
		const first = await startProgram({ cwd });
		const seen = await programOn(first.port);
		assert.equal(seen.kind, "known");
		assert.deepEqual(seen.kind === "known" && seen.pids, [first.pid]);
		assert.ok(seen.kind === "known" && seen.who[0]!.endsWith(`\t${cwd}`));
		await first.close();
		assert.deepEqual(await programOn(first.port), { kind: "none" });
		const again = await startProgram({ port: first.port, cwd });
		const now = await programOn(first.port);
		await again.close();
		assert.deepEqual(now.kind === "known" && now.who, seen.kind === "known" && seen.who);
	});

	it("Linux：只认本机连得到的，有认不全的就算认不出来", async () => {
		const root = await mkdtemp(join(tmpdir(), "hooty-proc-"));
		try {
			const line = (at: number, address: string, state: string, inode: number) =>
				`   ${at}: ${address} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1`;
			await mkdir(join(root, "net"));
			await writeFile(
				join(root, "net/tcp"),
				["  sl  local_address", line(0, "0100007F:1435", "0A", 101), line(1, "0100007F:1435", "01", 102)].join(
					"\n",
				),
			);
			await writeFile(
				join(root, "net/tcp6"),
				["  sl  local_address", line(0, "00000000000000000000000000000000:1F90", "0A", 201)].join("\n"),
			);
			await mkdir(join(root, "42/fd"), { recursive: true });
			await symlink("socket:[101]", join(root, "42/fd/7"));
			await symlink("/usr/bin/node", join(root, "42/exe"));
			await symlink("/home/me/site", join(root, "42/cwd"));
			assert.deepEqual(await listenersByProc(5173, root), [
				{ pid: 42, command: "/usr/bin/node", folder: "/home/me/site" },
			]);
			assert.deepEqual(await listenersByProc(8080, root), [], "找不到是哪个进程的");
			assert.deepEqual(await listenersByProc(5174, root), []);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("一起来的只认一次，刚认过的不再认，进程没了马上重认", async () => {
		let looks = 0;
		let program: PortProgram = { kind: "known", who: ["a"], pids: [process.pid] };
		const programs = new PortPrograms(async () => {
			looks++;
			return program;
		});
		await Promise.all([programs.recent(3000), programs.recent(3000), programs.recent(3000)]);
		await programs.recent(3000);
		assert.equal(looks, 1);
		const gone = await startProgram();
		await gone.close();
		program = { kind: "known", who: ["a"], pids: [gone.pid] };
		await programs.now(3000);
		await programs.recent(3000);
		assert.equal(looks, 3);
	});
});
