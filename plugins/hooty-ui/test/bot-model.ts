// 通过会话设置切换主对话的测试模型，并等工作进程应用新档位。
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context, until, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, type TestHarness, within } from "@earendil-works/pi-roam/v1/testing";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";

export async function chooseThinking(h: TestHarness, thinking: "high" | "medium") {
	const open = await h.harness(context);
	const settings = await h.host.registry(SessionSettings, context);
	const current = settings.value;
	assert.ok(current?.known && current.model);
	const agent = withTicks(open.objects!.agent, "configure")!;
	const model = { provider: current.model.provider, model: ids.model("faux-thinking"), thinking };
	await agent.setModel({ conversation: current.main, model }, context);
	await until(
		settings,
		(v) => v?.known === true && v.conversations.get(v.main)?.model?.thinking === thinking,
		within("切换推理档位", context),
	);
	await open.ready(context);
}
