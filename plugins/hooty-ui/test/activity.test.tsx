// 通过上游公开的组件标记来画，不直接调用 Hooty 自己的组件：上游换了接口，这里会先坏。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";

import web from "../web.tsx";

it("正在做和各种状态都画成 Hooty 的样子，上游的标记和读屏名称还在", async () => {
	const page = await pageStandIns(
		{
			tree: { workspace: ids.workspace("pi"), kind: ids.kind("pi.things.pi"), name: "Hooty" },
			builtIns: ["things", "transcript", "sessions", "mentions", "preferences", "chrome", "layout", "coding"],
			facets: [{ name: "hooty.ui", facet: web }],
		},
		context,
	);
	try {
		page.render(
			<>
				<WorkingMark working className="probe" />
				<WorkingMark working={false} />
				<SessionMark status="unread" />
				<SessionMark reason="断网了" status="failed" />
			</>,
		);
		await waitFor(() => assert.ok(document.querySelector('.probe[data-hooty-eyes="working"][data-working]')));
		assert.ok(document.querySelector('[data-hooty-eyes="still"]:not([data-working])'));
		assert.ok(document.querySelector('[data-session-mark="unread"][role="img"]')?.getAttribute("aria-label"));
		const failed = document.querySelector('[data-session-mark="failed"][role="img"]');
		assert.match(failed?.getAttribute("aria-label") ?? "", /断网了/, "出错的原因要读得出来");
		assert.ok(failed?.querySelector("svg"));
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});
