// Run in a separate test HOME using the exact preview's Node. The plugin
// loader normally compiles the TypeScript source. For this isolated test we
// must copy it out of node_modules before Node can strip the type annotations.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [app, hash] = process.argv.slice(2);
const edition = /\/Hooty Preview ([234])\.app$/.exec(app);
assert.ok(edition);
const id = `local.hooty.preview${edition[1]}`;
const helper = join(app, "Contents/Helpers/Hooty Computer.app");
const source = readFileSync(
	join(
		app,
		"Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-roam/plugins/hooty-computer/host/identity.ts",
	),
	"utf8",
);
async function load(text, name) {
	const path = join(process.cwd(), `${name}.mts`);
	writeFileSync(path, text, { flag: "wx" });
	return import(pathToFileURL(path));
}
const { inventoryOnly, registration, verifySignature } = await load(
	source,
	"pinned",
);
assert.equal(inventoryOnly, true);
if (edition[1] === "4") {
	const saved = process.argv;
	try {
		for (const mode of ["audit", "fill", "connect", "launch", "server"]) {
			process.argv = [process.execPath, saved[1], mode];
			const alternate = await load(source, `check-${mode}`);
			assert.equal(alternate.inventoryOnly, true);
		}
	} finally {
		process.argv = saved;
	}
}
const row = {
	application: app,
	hash,
	id,
	team: "LOCALTRIAL",
	pid: "45",
	slot: "781D3A1B-2908-492E-AB9A-048E7A2B7DB2",
};
assert.ok(registration(row));
for (const invalid of [
	{ id: "com.hooty.app.dev" },
	{ id: "local.hooty.ConsentPilot" },
	{ id: "local.hooty.preview" },
	...[2, 3, 4]
		.filter((x) => x !== Number(edition[1]))
		.map((n) => ({ id: `local.hooty.preview${n}` })),
	{ approval: "approved" },
	{ application: `${app}.copy` },
	{ team: "OTHERTRIAL" },
])
	assert.ok(!registration({ ...row, ...invalid }));
verifySignature(process.execPath, `${id}.node`, row.team);
verifySignature(helper, `${id}.computer`, row.team, hash);
assert.throws(() =>
	verifySignature(helper, `${id}.computer`, row.team, "a".repeat(40)),
);
assert.throws(() => verifySignature("/usr/bin/true", `${id}.node`, row.team));
const alternate = generateKeyPairSync("ed25519").publicKey.export({
	format: "jwk",
});
const other = await load(
	source.replace(
		/const publicKey = "[A-Za-z0-9+/]{43}=";/,
		`const publicKey = "${Buffer.from(alternate.x, "base64url").toString("base64")}";`,
	),
	"unrelated",
);
assert.throws(
	() => other.verifySignature(helper, `${id}.computer`, row.team, hash),
	/unmatched build/,
);
const witness = spawnSync(
	join(helper, "Contents/MacOS/ComputerBridge"),
	["--witness"],
	{ timeout: 7000, stdio: "pipe" },
);
assert.equal(witness.status, 77);
assert.equal(witness.stdout.length, 0);
console.log(
	"Pins: exact Node and helper accepted. Independent key, hash, IDs, path, approval and Node parent refused.",
);
