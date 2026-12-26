// Hooty：我们的云端没有的功能（`HOOTY_CLOUD.has`），界面上不出现；有的照常。
// 模型服务加不出来的那一条在 `plugins/providers/test/missing-models.test.ts`。
// roam-test: server plugins/radius/test/radius-fixture.ts

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HOOTY_CLOUD, type HootyCloudFeature } from "@earendil-works/pi-roam/v1";
import { waitFor } from "@testing-library/dom";
import { InviteOffer, RemoteDevicePart } from "../address-parts.tsx";
import { AccountPart, accountPage } from "./account-world.tsx";
import { signedIn } from "./radius-case.node.ts";

const shown = (selector: string) => document.querySelector(selector) !== null;

/** 这一页里当作云端的功能全有或全没有。每个用例都是新的一页，不用改回去。 */
function cloudHas(on: boolean): void {
	for (const feature of Object.keys(HOOTY_CLOUD.has) as HootyCloudFeature[]) HOOTY_CLOUD.has[feature] = on;
}

/** 邀请链接下面和“登录另一台设备”里的两块。 */
const PARTS = (
	<>
		<div data-invite="">
			<InviteOffer />
		</div>
		<div data-device="">
			<RemoteDevicePart />
		</div>
	</>
);

describe("云端没有的功能", () => {
	it("设置里只剩登录和远程访问", async () => {
		cloudHas(false);
		const { page, at } = await accountPage({ owner: true, signIn: signedIn });
		page.render(<AccountPart {...at} />);
		await waitFor(() => {
			for (const there of ["remote", "signed-in", "sign-out"]) assert.ok(shown(`[data-radius-${there}]`), there);
		});
		await page.loaded();
		for (const gone of ["models", "tools", "sync", "enroll", "machines", "open-ports"])
			assert.ok(!shown(`[data-radius-${gone}]`), gone);
	});

	it("邀请链接下面不说开远程访问，“登录另一台设备”照旧", async () => {
		cloudHas(false);
		const { page } = await accountPage({ owner: true, signIn: signedIn });
		page.render(PARTS);
		await waitFor(() => assert.ok(shown("[data-device] [data-radius-remote-turn-on]")));
		await page.loaded();
		assert.equal(document.querySelector("[data-invite]")?.childElementCount, 0);
	});

	it("云端能分享时，邀请链接下面可以直接开远程访问", async () => {
		cloudHas(true);
		const { page } = await accountPage({ owner: true, signIn: signedIn });
		page.render(PARTS);
		await waitFor(() => assert.ok(shown("[data-invite] [data-radius-remote-turn-on]")));
	});
});
