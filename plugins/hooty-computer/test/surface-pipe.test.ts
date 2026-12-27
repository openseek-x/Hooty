import { it } from "node:test";
import assert from "node:assert/strict";
import { endpoint } from "../host/surface-pipe.ts";
it("private surface pipe rejects partial, malformed UTF-8, multiple or oversized replies", async () => {
	for (const response of [
		`process.stdout.end('{"status":')`,
		`process.stdout.end(Buffer.from([34,255,34,10]))`,
		`process.stdout.end('{}\\n{}\\n')`,
		`process.stdout.end(' '.repeat(1048576)+'{}\\n')`,
	]) {
		const pipe = endpoint(process.execPath, [
			"-e",
			`process.stdin.once('data',()=>{${response};process.stdin.destroy()})`,
		]);
		try {
			await assert.rejects(pipe.send({ op: "windows" }));
			await assert.rejects(pipe.send({ op: "windows" }));
		} finally {
			pipe.close();
		}
	}
});
it("only one request can be in flight and UTF-8 survives packet boundaries", async () => {
	const pipe = endpoint(process.execPath, [
		"-e",
		`process.stdin.once('data',()=>{const b=Buffer.from('"🦉"\\n');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),5)})`,
	]);
	try {
		const first = pipe.send({ op: "windows" });
		await assert.rejects(pipe.send({ op: "windows" }));
		assert.equal(await first, "🦉");
		await assert.rejects(pipe.send({ op: "preflight", slot: "a".repeat(512) }));
	} finally {
		pipe.close();
	}
});
