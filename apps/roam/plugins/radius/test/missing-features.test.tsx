// Hooty：我们的云端没有的功能（`HOOTY_CLOUD.has`），界面上不出现，也加不出来；有的照常。

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { builtInModelProvider } from "../../providers/contract.ts";
import { RemoteDevicePart, RemoteOffer } from "../address-parts.tsx";
import { AccountPart, accountPage } from "./account-stand-ins.tsx";

const shown = (selector: string) => document.querySelector(selector) !== null;

describe("云端没有的功能", () => {
	// 上面引入的文件把功能都打开了，这里换回我们云端现在的样子。
	const { has } = HOOTY_CLOUD;
	const all = { ...has };
	before(() => {
		for (const feature of Object.keys(all) as (keyof typeof all)[]) has[feature] = false;
	});
	after(() => {
		Object.assign(has, all);
	});
	let page: PageStandIns | undefined;
	afterEach(() => page?.close(context));

	it("设置里只剩登录和远程访问", async () => {
		page = await accountPage({ owner: true });
		page.render(<AccountPart />);
		await waitFor(() => {
			for (const there of ["remote", "signed-in", "sign-out"]) assert.ok(shown(`[data-radius-${there}]`), there);
		});
		for (const gone of ["models", "tools", "sync", "enroll", "machines", "open-ports"])
			assert.ok(!shown(`[data-radius-${gone}]`), gone);
		assert.deepEqual(page.errors, []);
	});

	it("邀请链接下面不说开远程访问，“登录另一台设备”照旧", async () => {
		page = await accountPage({ owner: true });
		page.render(
			<>
				<div data-invite="">
					<RemoteOffer />
				</div>
				<div data-device="">
					<RemoteDevicePart />
				</div>
			</>,
		);
		await waitFor(() => assert.ok(shown("[data-device] [data-radius-remote-offer]")));
		assert.ok(!shown("[data-invite] [data-radius-remote-offer]"));
	});

	it("不能新加它的模型服务，别家的照旧", () => {
		assert.equal(builtInModelProvider("radius").info.make, undefined);
		assert.notEqual(builtInModelProvider("openrouter").info.make, undefined);
	});
});
