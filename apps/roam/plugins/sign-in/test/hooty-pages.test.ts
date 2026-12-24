// Hooty：登录和邀请的那几页，浏览器首选中文就说中文，别的说英文；样子换成 Hooty 的。

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, INVITE_PATH } from "@earendil-works/pi-roam/v1";
import { ENGLISH, prefersChinese, wordsFor } from "../hooty-pages.ts";
import { request, type SignInWorld, signInWorld } from "./support.ts";

let w: SignInWorld;
beforeEach(async () => {
	w = await signInWorld(context);
});
afterEach(() => w.close(context));

/** 首选语言是 languages 的浏览器打开邀请页看到的。 */
async function page(languages?: string): Promise<string> {
	const asked = request(`${INVITE_PATH}inv1.s3cret`);
	if (languages !== undefined) asked.headers.set("accept-language", languages);
	const answer = await w.fetch(asked);
	assert.equal(answer.status, 200);
	return answer.text();
}

describe("邀请页说浏览器的语言", () => {
	it("首选中文的说中文", async () => {
		for (const languages of ["zh-CN,zh;q=0.9,en;q=0.8", "zh", "zh-TW"]) {
			const html = await page(languages);
			for (const words of [
				'<html lang="zh-Hans">',
				"<title>Hooty</title>",
				"你的名字",
				">加入</button>",
				"不能用了",
			])
				assert.ok(html.includes(words), `${languages}：${words}`);
			assert.doesNotMatch(html, /Your name|Pi Roam/);
		}
	});

	it("别的说英文，产品名也是 Hooty", async () => {
		for (const languages of [undefined, "en-US,zh;q=0.5", "ja"]) {
			const html = await page(languages);
			assert.ok(html.includes('<html lang="en">') && html.includes("Your name"), languages);
			assert.ok(html.includes("<title>Hooty</title>") && html.includes("Continue to Hooty"), languages);
			assert.doesNotMatch(html, /[\u4e00-\u9fff]|\bPi\b/);
		}
	});

	it("名字原样放进句子", () => {
		const say = wordsFor("zh-CN");
		assert.equal(say("noAccess", "$& 小李"), "你现在没有权限打开这里。请“$& 小李”分享给你。");
		assert.equal(wordsFor("en"), ENGLISH);
		assert.equal(
			ENGLISH("noAccess", "$& Li"),
			"You don't have access to this Hooty. Ask $& Li to share it with you.",
		);
		assert.equal(prefersChinese("zhx"), false);
	});

	it("样子是 Hooty 的，深色也有", async () => {
		const sheet = await (await w.fetch(request(`${INVITE_PATH}link.css`))).text();
		assert.ok(sheet.includes("--semantic-color-background-fill-primary: #191937;"));
		assert.match(sheet, /prefers-color-scheme: dark[\s\S]*#ffc138/);
		// 还没加入的浏览器取不到别的地址，图要写在样式里。
		for (const [, url] of sheet.matchAll(/url\("([^"]*)"\)/g)) assert.ok(url?.startsWith("data:image/svg+xml,"), url);
	});
});
