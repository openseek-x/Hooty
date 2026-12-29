import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

function temporary(t) {
	const dir = mkdtempSync(join(tmpdir(), "hooty-desktop-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

it("桌面版本只递增一次，恢复同一提交时复用标签，UTC 月日和小时按十进制转换", (t) => {
	const dir = temporary(t);
	writeFileSync(
		join(dir, "git"),
		`#!/bin/bash
case "$1" in
	tag) echo v1.20.100 ;;
	rev-parse) if [[ "$2" == HEAD ]]; then echo "$TEST_HEAD"; else echo tagged; fi ;;
	log) echo 202609080009 ;;
	*) exit 1 ;;
esac
`,
		{ mode: 0o700 },
	);
	for (const [commit, version] of [
		["next", "2.0.0"],
		["tagged", "1.20.100"],
	]) {
		const output = execFileSync(
			"bash",
			[join(import.meta.dirname, "../desktop-version.sh")],
			{
				env: { PATH: `${dir}:${process.env.PATH}`, TEST_HEAD: commit },
				encoding: "utf8",
			},
		);
		assert.equal(output, `short=${version}\nmsix=2026.908.9.0\n`);
	}
});

// 这里仅验证汇总步骤读取的元数据。证书和包的实际信任由 Windows 实装测试覆盖。
function release(t, variant) {
	const dir = temporary(t);
	const assets = join(dir, "assets");
	mkdirSync(assets);
	mkdirSync(join(dir, "AppxMetadata"));
	writeFileSync(join(dir, "AppxSignature.p7x"), "fixture");
	writeFileSync(join(dir, "app.msix"), "app");
	const prefix = variant === "dev" ? "Hooty-Dev" : "Hooty";
	const publisher = variant === "dev" ? "CN=Hooty CI" : "CN=Example";
	const id = variant === "dev" ? "Hooty.DesktopDev" : "Hooty.Desktop";
	const msix = "2026.908.9.0";
	function add(name, data) {
		const hash = createHash("sha256").update(data).digest("hex");
		writeFileSync(join(assets, name), data);
		writeFileSync(join(assets, `${name}.sha256`), `${hash}  ${name}\n`);
	}
	const dmg = `${prefix}-2.0.0.dmg`;
	add(dmg, "image");
	function bundle(name, arch = name, subject = publisher) {
		const manifest = "AppxMetadata/AppxBundleManifest.xml";
		writeFileSync(
			join(dir, manifest),
			`<Bundle xmlns="urn:fixture">
			<Identity Name="${id}" Publisher="${subject}" Version="${msix}"/>
			<Packages><Package Type="application" Version="${msix}" Architecture="${arch}" FileName="app.msix"/></Packages>
		</Bundle>`,
		);
		add(
			`${prefix}-2.0.0-windows-${name}.msixbundle`,
			execFileSync(
				"zip",
				["-q", "-", manifest, "AppxSignature.p7x", "app.msix"],
				{ cwd: dir },
			),
		);
	}
	function check(version = msix) {
		return spawnSync(
			"python3",
			[
				"-I",
				join(import.meta.dirname, "../verify-desktop-assets.py"),
				assets,
				variant,
				"2.0.0",
				version,
			],
			{
				encoding: "utf8",
				env: { PATH: process.env.PATH, WINDOWS_PUBLISHER: "CN=Example" },
			},
		);
	}
	return { bundle, check, dmg: join(assets, dmg) };
}

it("开发包必须双架构齐全，包内架构、版本和 SHA-256 均与本次运行一致", (t) => {
	const { bundle, check, dmg } = release(t, "dev");
	bundle("x64");
	assert.match(check().stderr, /Expected exactly/);
	bundle("arm64", "x64");
	assert.match(check().stderr, /Unexpected bundle/);
	bundle("arm64");
	assert.match(check("2026.908.10.0").stderr, /Unexpected bundle/);
	const result = check();
	assert.equal(result.status, 0, result.stderr);
	writeFileSync(dmg, "modified");
	assert.match(check().stderr, /checksum/);
});

it("正式包即使文件名和包名正确，也拒绝测试发布者", (t) => {
	const { bundle, check } = release(t, "public");
	bundle("x64");
	bundle("arm64", "arm64", "CN=Hooty CI");
	assert.match(check().stderr, /Unexpected bundle/);
	bundle("arm64");
	const result = check();
	assert.equal(result.status, 0, result.stderr);
});
