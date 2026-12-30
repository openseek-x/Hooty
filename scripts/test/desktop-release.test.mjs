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
	tag) echo "$LAST_TAG" ;;
	rev-parse) if [[ "$2" == HEAD ]]; then echo "$TEST_HEAD"; else echo tagged; fi ;;
	log) echo 202609080009 ;;
	*) exit 1 ;;
esac
`,
		{ mode: 0o700 },
	);
	for (const [tag, commit, version, scope] of [
		["v1.20.100", "next", "2.0.0", "public"],
		["v1.20.100", "tagged", "1.20.100", "public"],
		["v0.0.7", "next", "0.0.8", "mac-only"],
		["v0.0.8", "tagged", "0.0.8", "mac-only"],
		["v0.0.8", "next", "0.0.9", "portable"],
		["v0.0.9", "tagged", "0.0.9", "portable"],
		["v0.0.9", "next", "0.0.10", "public"],
	]) {
		const output = execFileSync(
			"bash",
			[join(import.meta.dirname, "../desktop-version.sh")],
			{
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					TEST_HEAD: commit,
					LAST_TAG: tag,
				},
				encoding: "utf8",
			},
		);
		assert.equal(
			output,
			`short=${version}\nmsix=2026.908.9.0\nrelease=${scope}\n`,
		);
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
	const prefix = variant === "public" ? "Hooty" : "Hooty-Dev";
	const publisher = variant === "public" ? "CN=Example" : "CN=Hooty CI";
	const id = variant === "public" ? "Hooty.Desktop" : "Hooty.DesktopDev";
	const msix = "2026.908.9.0";
	function add(name, data) {
		const hash = createHash("sha256").update(data).digest("hex");
		writeFileSync(join(assets, name), data);
		writeFileSync(join(assets, `${name}.sha256`), `${hash}  ${name}\n`);
	}
	const dmg = variant.startsWith("dev")
		? "Hooty-Dev-2.0.0.dmg"
		: "Hooty-2.0.0.dmg";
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
	function portable(name, arch = name, version = "2.0.0") {
		const app = join(dir, "Hooty");
		const runtime = join(app, "runtime");
		const dist = join(runtime, "node_modules/@earendil-works/pi-roam/dist");
		mkdirSync(dist, { recursive: true });
		mkdirSync(join(runtime, "chromium"), { recursive: true });
		const exe = Buffer.alloc(70);
		exe.write("MZ");
		exe.writeUInt32LE(64, 60);
		exe.write("PE", 64);
		exe.writeUInt16LE(arch === "x64" ? 0x8664 : 0xaa64, 68);
		writeFileSync(join(app, "Hooty.exe"), exe);
		writeFileSync(join(app, "version.txt"), version);
		writeFileSync(join(runtime, "node.exe"), exe);
		writeFileSync(
			join(runtime, "chromium/chrome-headless-shell.exe"),
			"browser",
		);
		writeFileSync(join(dist, "pi-roam.js"), "launcher");
		add(
			`Hooty-2.0.0-windows-${name}.zip`,
			execFileSync("zip", ["-qr", "-", "Hooty"], { cwd: dir }),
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
	return { bundle, portable, check, dmg: join(assets, dmg) };
}

it("解压版要求两个架构与版本匹配，拒绝掺入演练包", (t) => {
	for (const scope of ["portable", "dev-portable"]) {
		const { portable, bundle, check } = release(t, scope);
		portable("arm64");
		assert.match(check().stderr, /Expected exactly/);
		portable("x64", "arm64");
		assert.match(check().stderr, /Unexpected portable architecture/);
		portable("x64", "x64", "1.0.0");
		assert.match(check().stderr, /Unexpected portable version/);
		portable("x64");
		const result = check();
		assert.equal(result.status, 0, result.stderr);
		bundle("arm64");
		assert.match(check().stderr, /Expected exactly/);
	}
});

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

it("只发 Mac 时仍须验证两个 Windows 开发包和正式 DMG 的摘要", (t) => {
	const { bundle, check, dmg } = release(t, "mac-only");
	bundle("arm64");
	assert.match(check().stderr, /Expected exactly/);
	bundle("x64", "x64", "CN=Example");
	assert.match(check().stderr, /Unexpected bundle/);
	bundle("x64");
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
