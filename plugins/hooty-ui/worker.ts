// 会话进程里的两样东西：AI 做事前的那道关，和发布文件的工具。

import { contribute, defineFacet, untilAborted } from "@earendil-works/pi-roam/v1";
import { defineExtension, type Extension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { commandStep } from "./ask-command.ts";
import { askFirst } from "./ask-first.ts";
import { publishStep } from "./ask-publish.ts";
import { hooty } from "./plugin.ts";
import { publishTools } from "./publish-tools.ts";
import { Publishing } from "./publishing.ts";

export default defineFacet((host) => {
	contribute(host, hooty.id("guard"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const gate = askFirst(session, [commandStep, publishStep(session)]);
		self.contribute(HarnessPlugins, [defineExtension({ name: hooty.id("guard"), hooks: [gate] })]);
	});
	// 登录了、这个会话的 AI 又有权限，才有发布的工具；变了就跟着变。
	contribute(host, hooty.id("links"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const tools = publishTools(session);
		const given = self.writable<readonly Extension[]>([]);
		self.contribute(HarnessPlugins, given);
		const publishing = self.get(Publishing, { session });
		self.onLive(async (ctx) => {
			const on = await publishing.on.watch(ctx);
			const follow = (now: boolean) => given.set(now ? [tools] : []);
			try {
				follow(on.value);
				on.start(async (call) => {
					if (call.kind === "value") follow(call.value);
				});
				await untilAborted(ctx);
			} finally {
				await on.stop();
			}
		});
	});
});
