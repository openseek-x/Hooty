// 浏览器测试共用：开一个有项目、有会话、有模型的临时 Pi，以及读页面用的几个短写。
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type DESKTOP,
	ids,
	openPage,
	owner,
	type PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

const HOOTY = join(import.meta.dirname, "..");
export const START = "[data-coding-start-composer]";
export const q = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
export const has = (selector: string) => `${q(selector)}!==null`;
export const css = (selector: string, property: string, pseudo?: string) =>
	`getComputedStyle(${q(selector)}${pseudo === undefined ? "" : `, ${JSON.stringify(pseudo)}`})[${JSON.stringify(property)}]`;

/** 一个有项目、有会话、有模型的 Pi。给了 `script`，会话就用上那个模型，一次次照着回答。 */
export function open(viewport: typeof DESKTOP | typeof PHONE, script?: readonly string[]) {
	return openPage(
		{
			viewport,
			colorScheme: "light",
			allowWarnings: "只检查 Hooty 的界面",
			plugins: [TEST_MODEL_PROVIDER, HOOTY],
			as: async (server, ctx) => {
				const by = await owner(server, ctx);
				await server.host.root(async (c) => {
					const store = await thingsStore(server.host, c);
					const { pi } = store;
					const answers = { workspace: pi, by, script: script ?? ["hooty-answer"] };
					const provider = await testModelProvider(server, answers, c);
					const input = script && { model: { provider, model: ids.model("faux-1"), thinking: "off" } };
					const who = { kind: "person", person: by.person } as const;
					const folder = await mkdtemp(join(tmpdir(), "hooty-test-"));
					await store.makeWorkspace(
						{ kind: Project.name, workspace: pi, name: "P", input: { folder }, by: who },
						c,
					);
					await store.makeWorkspace(
						{ kind: SessionWorkspace.name, workspace: pi, name: "S", input: input ?? {}, by: who },
						c,
					);
				}, ctx);
				return by;
			},
		},
		context,
	);
}
