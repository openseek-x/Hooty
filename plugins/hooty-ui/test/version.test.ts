// 侧边栏底部的版本号：只有 macOS 应用注入宿主桥时才显示，点一下让应用检查更新。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { has, open, q } from "./open.ts";

it("电脑：只有应用里有版本号；显示版本，点一下检查更新，收起后隐藏", { skip: BROWSER_SKIP }, async () => {
	const page = await open(DESKTOP);
	const b = page.browser;
	try {
		await page.open("/");
		await b.wait(has("[data-hooty-you]"));
		// 浏览器里没有应用桥，不显示版本号。
		assert.ok(!(await b.evaluate(has("[data-hooty-version]"))));

		await b.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `window.hootyHost = Object.freeze({
				version: "0.0.1",
				checkForUpdates() { window.checked = (window.checked ?? 0) + 1; },
			});`,
		});
		await b.reload();
		await b.wait(`${has("[data-hooty-you]")} && ${has("[data-hooty-version]")}`);
		assert.equal(await b.evaluate(`${q("[data-hooty-version]")}.textContent`), "v0.0.1");
		await b.click("[data-hooty-version]");
		await b.wait("window.checked === 1");

		// 版本号只在展开或悬停预览时可见。
		await b.click("[data-hooty-rail-head] [data-coding-rail-collapse]");
		await b.wait(has("[data-coding-rail-foot][data-compact]"));
		const visible = `${q("[data-hooty-version]")}?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`;
		assert.equal(await b.evaluate(visible), false);
		await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: DESKTOP.height / 2 });
		await b.wait(has("[data-coding-sidebar]:hover"));
		assert.equal(await b.evaluate(visible), true);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(context);
	}
});
