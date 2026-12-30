import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const publish = join(
	import.meta.dirname,
	"../../apps/roam-mac/scripts/publish-github.sh",
);
const sha = "a".repeat(40);
const other = "b".repeat(40);

// Run the real publisher outside a checkout, with no credentials and no network.
function channel(t) {
	const dir = mkdtempSync(join(tmpdir(), "hooty-release-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const write = (name, text) =>
		writeFileSync(join(dir, name), text, { mode: 0o700 });
	write("version", "0.1.2\n");
	write("upload", "Hooty-0.1.2.dmg\nappcast.xml\n");
	write("Hooty-0.1.2.dmg", "fixture");
	for (const arch of ["x64", "arm64"]) {
		write(`Hooty-0.1.2-windows-${arch}.msixbundle`, arch);
		write(`Hooty-0.1.2-windows-${arch}.zip`, arch);
	}
	const feed = (build, signature) =>
		`<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:version>${build}</sparkle:version><enclosure url="https://github.com/test/fixture/releases/download/v0.1.2/Hooty-0.1.2.dmg" length="7" sparkle:edSignature="${signature}"/></item></channel></rss>`;
	write("appcast.xml", feed("202612270945", "original"));
	write(
		"git",
		`#!/bin/bash
case "$*" in
  "rev-parse HEAD") echo "$CHECKOUT" ;;
  "ls-remote --exit-code origin refs/heads/main") [[ -n "$TIP" ]] && printf '%s\\trefs/heads/main\\n' "$TIP" ;;
  "push origin $VERIFIED_SHA:refs/tags/v0.1.2") echo "$*" >>actions; [[ -z "$CONFLICT" ]] ;;
  *) exit 2 ;;
esac
`,
	);
	write(
		"gh",
		`#!/bin/bash
set -e
[[ -z "$SPARKLE_PRIVATE_KEY" ]] || exit 2
echo "$*" >>actions
case "$*" in
  "release view v0.1.2 "*"--json isDraft -q .isDraft")
    if [[ -n "$UNKNOWN" ]]; then echo unknown
    elif [[ -f public ]]; then echo false
    elif [[ -f draft ]]; then echo true
    else exit 1; fi ;;
  "release view v0.1.2 "*"--json assets "*)
    for file in assets/*; do
      [[ -z "$PARTIAL" || "$file" != *arm64.msixbundle ]] || continue
      sha="$(shasum -a 256 "$file" | cut -d' ' -f1)"
      printf '%s\\tsha256:%s\\n' "$(basename "$file")" "$sha"
    done ;;
  "release create v0.1.2 "*) [[ ! -f public ]] && touch draft ;;
  "release upload v0.1.2 "*)
    [[ -f draft && -z "$UPLOAD_FAIL" ]] || exit 1
    mkdir -p assets; cp "$4" "$5" assets/
    if [[ "$6" != "-R" ]]; then cp "$6" "$7" assets/; fi
    if [[ -n "$EXTRA" ]]; then cp "$4" assets/unexpected.msixbundle; fi
    if [[ -n "$DAMAGED" ]]; then echo changed >>"assets/$(basename "$6")"; fi ;;
  "release edit v0.1.2 "*) mv draft public ;;
  "release download v0.1.2 "*)
    [[ -f public && "$6" == --dir && -z "$MISSING" ]] || exit 1
    cp assets/* "$7/"
    case "$BAD" in
      xml) echo bad >> "$7/appcast.xml" ;;
      length) echo bad >> "$7/Hooty-0.1.2.dmg" ;;
      dmg) printf changed > "$7/Hooty-0.1.2.dmg" ;;
    esac ;;
  "release view mac "*) exit 0 ;;
  "release upload mac "*) [[ -z "$FEED_FAIL" ]] || exit 1; cp "$4" served ;;
  *) exit 2 ;;
esac
`,
	);
	write(
		"sign_update",
		`#!/bin/bash
[[ "$1 $2 $3 $4" == "--ed-key-file - --verify --" && "$(cat)" == fake ]] || exit 1
case "$5" in
  */appcast.xml) cmp -s "$5" assets/appcast.xml ;;
  */Hooty-0.1.2.dmg) [[ "$6" == original ]] && cmp -s "$5" assets/Hooty-0.1.2.dmg ;;
  *) exit 2 ;;
esac
`,
	);
	write(
		"curl",
		`#!/bin/bash
while [[ $# -gt 1 ]]; do
  if [[ "$1" = "-o" ]]; then cp served "$2"; exit; fi
  shift
done
exit 1
`,
	);
	return (options = {}) => {
		write("actions", "");
		if (options.REBUILD) {
			write("Hooty-0.1.2.dmg", "rebuilt");
			write("appcast.xml", feed(options.REBUILD, "rebuilt"));
		}
		const result = spawnSync(
			"/bin/bash",
			[
				publish,
				dir,
				"mac",
				"test/fixture",
				"https://example.invalid/mac/appcast.xml",
			],
			{
				cwd: dir,
				encoding: "utf8",
				// 只用来发现卡死。GitHub 的机器忙时，脚本正常也要跑 5 秒以上。
				timeout: 60_000,
				env: {
					PATH: `${dir}:/usr/bin:/bin`,
					GITHUB_REF: "refs/heads/main",
					GITHUB_SHA: sha,
					VERIFIED_SHA: sha,
					CHECKOUT: sha,
					TIP: sha,
					SPARKLE_BIN: dir,
					SPARKLE_PRIVATE_KEY: "fake",
					...options,
				},
			},
		);
		assert.ifError(result.error);
		return {
			...result,
			actions: readFileSync(join(dir, "actions"), "utf8"),
			served: () => readFileSync(join(dir, "served"), "utf8"),
		};
	};
}

it("refuses unverified commits, non-main refs and stale or unreachable main before any publish", (t) => {
	const run = channel(t);
	for (const options of [
		{ VERIFIED_SHA: "" },
		{ GITHUB_REF: "refs/heads/dev" },
		{ GITHUB_SHA: other },
		{ CHECKOUT: other },
		{ TIP: other },
		{ TIP: "" },
	]) {
		const result = run(options);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /verify-release-source/);
		assert.equal(result.actions, "");
	}
});

it("reserves the tested commit without forcing a tag, and publishes the DMG before the feed", (t) => {
	const run = channel(t);
	const conflict = run({ CONFLICT: "1" });
	assert.equal(conflict.status, 1);
	assert.equal(conflict.actions, `push origin ${sha}:refs/tags/v0.1.2\n`);
	const failed = run({ UPLOAD_FAIL: "1" });
	assert.equal(failed.status, 1);
	assert.match(
		failed.actions,
		/release create v0\.1\.2 .*--verify-tag --draft/,
	);
	assert.doesNotMatch(failed.actions, /release edit|release upload mac/);
	const retry = run();
	assert.equal(retry.status, 0, retry.stderr);
	assert.doesNotMatch(retry.actions, /release create v0/);
	assert.match(
		retry.actions,
		/windows-x64\.msixbundle .*windows-arm64\.msixbundle/,
	);
	assert.match(
		retry.actions,
		/release upload v0\.1\.2 .*\.dmg .*\nrelease view v0\.1\.2 .*--json assets .*\nrelease edit v0\.1\.2 .*--draft=false\nrelease view mac .*\nrelease upload mac .*appcast\.xml/,
	);
	assert.match(retry.stdout, /serves build 202612270945/);
});

it("解压版只公开两份 ZIP、DMG 和更新源，拒绝额外的测试包", (t) => {
	const scope = { DESKTOP_RELEASE: "portable" };
	const result = channel(t)(scope);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.actions, /windows-x64\.zip .*windows-arm64\.zip/);
	assert.doesNotMatch(result.actions, /msixbundle/);
	const extra = channel(t)({ ...scope, EXTRA: "1" });
	assert.notEqual(extra.status, 0);
	assert.doesNotMatch(extra.actions, /release edit|release upload mac/);
});

it("repairs a failed feed from the signed public pair even when a rebuild differs", (t) => {
	const run = channel(t);
	const failed = run({ FEED_FAIL: "1" });
	assert.equal(failed.status, 1);
	assert.match(failed.actions, /release edit v0\.1\.2 .*--draft=false/);
	assert.match(failed.stderr, /cannot upload appcast/);
	const retry = run({ REBUILD: "202612270945" });
	assert.equal(retry.status, 0, retry.stderr);
	assert.doesNotMatch(
		retry.actions,
		/release (create|edit|upload|delete-asset) v/,
	);
	assert.match(
		retry.actions,
		/release download v0\.1\.2 .*--pattern Hooty-0\.1\.2\.dmg --pattern appcast\.xml/,
	);
	assert.match(retry.served(), /edSignature="original"/);
});

it("stops on an unknown release state, missing assets, bad signatures or a mismatched public build", (t) => {
	const run = channel(t);
	assert.equal(run({ FEED_FAIL: "1" }).status, 1);
	for (const [options, reason] of [
		[{ UNKNOWN: "1" }, /unknown release state/],
		[{ MISSING: "1" }, /cannot recover/],
		[{ BAD: "xml" }, /invalid signature on appcast/],
		[{ BAD: "length" }, /length mismatch/],
		[{ BAD: "dmg" }, /invalid signature on Hooty/],
		[{ REBUILD: "202612270946" }, /public build differs/],
	]) {
		const result = run(options);
		assert.equal(result.status, 1);
		assert.match(result.stderr, reason);
		assert.doesNotMatch(
			result.actions,
			/release (create|edit|upload|delete-asset)/,
		);
	}
});

it("单发 Mac 只公开 DMG 和更新源，修复频道时不覆盖已公开的文件", (t) => {
	const run = channel(t);
	const scope = { DESKTOP_RELEASE: "mac-only" };
	const failed = run({ ...scope, FEED_FAIL: "1" });
	assert.equal(failed.status, 1);
	assert.match(
		failed.actions,
		/release upload v0\.1\.2 .*\.dmg .*appcast\.xml -R/,
	);
	assert.doesNotMatch(failed.actions, /msixbundle/);
	assert.match(failed.actions, /release edit v0\.1\.2 .*--draft=false/);
	const retry = run({ ...scope, REBUILD: "202612270945" });
	assert.equal(retry.status, 0, retry.stderr);
	assert.doesNotMatch(
		retry.actions,
		/release (create|edit|upload|delete-asset) v/,
	);
	assert.match(retry.served(), /edSignature="original"/);
});

it("未知发布范围或 Mac 草稿混入测试包时停止发布", (t) => {
	const run = channel(t);
	const invalid = run({ DESKTOP_RELEASE: "other" });
	assert.equal(invalid.status, 1);
	assert.equal(invalid.actions, "");
	const extra = run({ DESKTOP_RELEASE: "mac-only", EXTRA: "1" });
	assert.equal(extra.status, 1);
	assert.match(extra.stderr, /unexpected assets/);
	assert.doesNotMatch(extra.actions, /release edit|release upload mac/);
});

it("任一 Windows 安装包上传不完整或摘要不符时不公开草稿，也不更新 Mac 频道", (t) => {
	const run = channel(t);
	for (const options of [{ PARTIAL: "1" }, { DAMAGED: "1" }]) {
		const result = run(options);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /missing uploaded asset|wrong draft digest/);
		assert.doesNotMatch(result.actions, /release edit|release upload mac/);
	}
});
