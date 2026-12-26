import assert from "node:assert/strict";
import { it } from "node:test";
import { randomUUID } from "node:crypto";
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	testServer,
	testHarness,
	TEST_MODEL_PROVIDER,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { plugin } from "./setup.ts";
import { runtime } from "../host/runtime.ts";
import { tool } from "./agent-choice.ts";

it("real Worker: per-intent desktop lookup, no metadata spill and no fallback after refusal", async () => {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("directory", context),
		);
		assert.ok(desk);
		const name = "Example " + randomUUID();
		const id = "b".repeat(64);
		let lookups = 0,
			prompts = 0;
		desk.bindDirectory({
			dispose() {},
			async lookup({ intent, query }) {
				assert.equal(intent, "spreadsheet");
				assert.equal(query, undefined);
				lookups++;
				return {
					status: "listed",
					entries: [
						{
							name,
							key: { identity: id, intent, query: name },
							verify() {},
							async authorize() {
								prompts++;
								return { status: "declined" };
							},
						},
					],
				};
			},
		});
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code =
				tool +
				`const list=await ask({op:'candidates',intent:'spreadsheet'});const row=list.candidates?.[0];if(!row)return list.status;
 const refused=await ask({op:'open',candidate:row.candidate,reason:'检查空白表格。'});
 const other=await ask({op:'candidates',intent:'text'});return JSON.stringify([Object.keys(row).sort(),refused.status,other.status]);`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			assert.equal((await h.ask("检查一个表格窗口", context)).status, "done");
			const result = h.results().at(-1)!;
			assert.equal(result.isError, false, result.text.slice(0, 160));
			assert.ok(!result.text.includes(id));
			assert.deepEqual(JSON.parse(result.text.trimEnd().split("\n").at(-1)!), [
				["candidate", "name"],
				"declined",
				"stopped",
			]);
			assert.deepEqual(
				[lookups, prompts, h.errors, server.errors],
				[1, 1, [], []],
			);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
