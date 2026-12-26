import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BrowserLibrary } from "../host/library.ts";
import { canSaveAddress } from "../saved-url.ts";

it("keeps only ordinary HTTP links, never sign-in redirects, credentials or signed links", () => {
	for (const url of [
		"about:blank",
		"data:text/html,abc",
		"file:///tmp/a",
		"https://user:pass@example.org/",
		"https://example.org/auth/callback",
		"https://example.org/download?X-Amz-Signature=1234",
		"https://example.org/#access_token=secret",
		"https://example.org/?c%6Fde=secret",
		"https://example.org/?api_key=secret",
		"https://example.org/?next=https%3A%2F%2Fexample.org%2Flogin",
		"https://example.org/checkout",
	])
		assert.equal(canSaveAddress(url), false, url);
	assert.equal(
		canSaveAddress("https://example.org/help?q=tools#download"),
		true,
	);
});

it("separates owners, deduplicates visits, persists preferences and expires only local history after 30 days", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hooty-history-"));
	let clock = Date.now();
	let library = new BrowserLibrary(dir, () => clock);
	t.after(async () => {
		library.close();
		await rm(dir, { recursive: true, force: true });
	});
	const url = "https://example.com/a";
	const visits = () => library.list("owner", "history").entries;
	let changes = 0;
	const off = library.watch("owner", () => {
		changes++;
	});
	library.save("other", "history", url, "Other");
	assert.equal(changes, 0);
	library.save("owner", "history", url, "First");
	library.save("owner", "history", url, "Updated 书签");
	library.save("owner", "history", `${url}?token=secret`, "Rejected");
	library.save("owner", "bookmarks", url, "Saved");
	assert.equal(changes, 3);
	off();
	assert.equal(visits().length, 1);
	assert.equal(
		library.list("owner", "history", "书签").entries[0].title,
		"Updated 书签",
	);
	assert.equal(library.hasBookmark("other", url), false);
	library.setRemember("owner", false);
	library.close();
	library = new BrowserLibrary(dir, () => clock);
	library.save("owner", "history", `${url}2`, "Paused");
	assert.equal(visits().length, 1);
	assert.equal(library.remember("owner"), false);
	assert.equal(library.hasBookmark("owner", url), true);
	library.clearHistory("owner");
	assert.equal(visits().length, 0);
	assert.equal(library.list("other", "history").entries.length, 1);
	clock += 30 * 24 * 60 * 60 * 1000;
	assert.equal(library.list("other", "history").entries.length, 0);
	assert.equal(library.hasBookmark("owner", url), true);
	library.remove("owner", "bookmarks", url);
	assert.equal(library.hasBookmark("owner", url), false);
	library.setRemember("owner", true);
	for (let i = 0; i < 41; i++)
		library.save("owner", "history", url + i, "Page");
	assert.equal(library.list("owner", "history").more, true);
	assert.equal(
		library.list("owner", "history", "", 40).entries[0].url,
		`${url}0`,
	);
});
