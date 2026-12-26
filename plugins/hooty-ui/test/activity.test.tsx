// 通过上游公开的组件标记来画，不直接调用 Hooty 自己的组件：上游换了接口，这里会先坏。插件本身由测试页自动加载。
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";

it("正在做和各种状态都画成 Hooty 的样子，上游的标记和读屏名称还在", async () => {
	const page = await componentPage({
		builtIns: ["things", "transcript", "sessions", "mentions", "preferences", "chrome", "layout", "coding"],
	});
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
});
