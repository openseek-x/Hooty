import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	chmod,
	mkdir,
	mkdtemp,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { embeddedPath, verifyEmbedded } from "../host/bundled.ts";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
async function snapshot(out: string, version: string) {
	const manifest = `${digest(version)} ${version.length} chromium/chrome-headless-shell\n${digest("icu")} 3 chromium/icudtl.dat\n`;
	const root = join(out, digest(manifest));
	const bin = join(root, "chromium", "chrome-headless-shell");
	await mkdir(join(root, "chromium"), { recursive: true });
	await writeFile(join(root, "MANIFEST"), manifest);
	await writeFile(bin, version, { mode: 0o755 });
	await writeFile(join(root, "chromium/icudtl.dat"), "icu");
	return { node: join(root, "node/bin/node"), root, bin };
}

it("binds a running host to its app snapshot across upgrade and rollback without a global current engine", async (t) => {
	const out = await mkdtemp(join(tmpdir(), "browser-upgrade-"));
	t.after(() => rm(out, { recursive: true, force: true }));
	const a = await snapshot(out, "first");
	assert.equal(embeddedPath(a.node), a.bin);
	const b = await snapshot(out, "second");
	for (const copy of [a, b, a]) {
		assert.equal(embeddedPath(copy.node), copy.bin);
		await verifyEmbedded(copy.bin);
	}
	await writeFile(join(b.root, "chromium/icudtl.dat"), "bad");
	await assert.rejects(verifyEmbedded(b.bin), /corrupt/);
	await verifyEmbedded(a.bin);
	await writeFile(join(b.root, "MANIFEST"), "");
	await assert.rejects(verifyEmbedded(b.bin), /manifest changed/);
});

it("refuses missing, linked, non-executable and unlisted engine files and never searches a sibling", async (t) => {
	const out = await mkdtemp(join(tmpdir(), "browser-path-"));
	t.after(() => rm(out, { recursive: true, force: true }));
	const a = await snapshot(out, "first");
	const b = await snapshot(out, "second");
	await chmod(a.bin, 0o644);
	assert.equal(embeddedPath(a.node), undefined);
	await rm(a.bin);
	assert.equal(embeddedPath(a.node), undefined);
	await symlink(b.bin, a.bin);
	assert.equal(embeddedPath(a.node), undefined);
	await assert.rejects(verifyEmbedded(a.bin), /unexpected/);
	await writeFile(join(b.root, "chromium/extra.pak"), "extra");
	await assert.rejects(verifyEmbedded(b.bin), /unexpected/);
	await rm(join(b.root, "chromium/extra.pak"));
	await rm(join(b.root, "chromium/icudtl.dat"));
	await assert.rejects(verifyEmbedded(b.bin), /incomplete/);
});
