import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { DownloadShelf } from "../host/downloads.ts";

async function setup(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "hooty-shelf-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const canceled = new Set<string>();
	const shelf = new DownloadShelf(
		dir,
		async (id) => {
			canceled.add(id);
		},
		() => {},
	);
	const start = (name: string, session = "s") => {
		const guid = randomUUID();
		shelf.event(
			{
				guid,
				suggestedFilename: name,
				url: "https://example.org/private?token=secret",
			},
			true,
			session,
		);
		return guid;
	};
	return { dir, canceled, shelf, start };
}

it("rejects unassigned downloads, masked executables, excess size and profile-wide overcommit", async (t) => {
	const { canceled, shelf, start } = await setup(t);
	const orphan = start("child.txt", "");
	assert.ok(canceled.has(orphan));
	assert.deepEqual(shelf.list("s"), []);
	for (const name of [
		"invoic\u202ee.PdF.ExE",
		`${"资料📄".repeat(75)}.command`,
		"setup.msix. ",
	]) {
		const guid = start(name);
		assert.ok(canceled.has(guid));
		const item = shelf.list("s")[0];
		assert.ok(item.blocked);
		assert.equal(item.url, "https://example.org");
		assert.ok(Buffer.byteLength(item.filename) <= 180);
		await assert.rejects(shelf.reader("s", guid));
	}
	const limit = 128 * 1024 * 1024;
	const huge = start("large.zip");
	shelf.event({ guid: huge, receivedBytes: limit + 1 }, false);
	assert.ok(canceled.has(huge));
	for (let i = 0; i < 4; i++) {
		const guid = start("data.csv", "other");
		shelf.event({ guid, totalBytes: limit }, false);
		assert.ok(!canceled.has(guid));
	}
	const overflow = start("tiny.txt");
	shelf.event({ guid: overflow, totalBytes: 1 }, false);
	assert.ok(canceled.has(overflow));
});

it("serves only isolated regular files, and stops a reader when the copy is removed", async (t) => {
	const { dir, shelf, start } = await setup(t);
	const external = join(dir, "outside");
	await writeFile(external, "abc");
	const guid = start("report.txt");
	const file = join(dir, guid);
	shelf.event({ guid, state: "completed", receivedBytes: 3 }, false);
	for (const make of [link, symlink]) {
		await make(external, file);
		await assert.rejects(shelf.reader("s", guid));
		await rm(file);
	}
	await writeFile(file, "wrong size");
	await assert.rejects(shelf.reader("s", guid));
	await writeFile(file, "xyz");
	const reader = await shelf.reader("s", guid);
	try {
		assert.equal((await reader.read(0, 1)).toString(), "x");
		await shelf.remove("s", guid);
		await assert.rejects(reader.read(1, 2));
	} finally {
		await reader.close();
	}
});
