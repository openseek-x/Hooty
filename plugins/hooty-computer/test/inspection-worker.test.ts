import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { directory, type Transport } from "../host/catalog.ts";
import {
	beforeInspectionIssue,
	blocks,
	explain,
	mayResume,
} from "../host/interrupt.ts";
import { runtime } from "../host/runtime.ts";
import { pilot as tool } from "./agent-choice.ts";
import { pilotFixture } from "./setup.ts";

it("real Worker: one already-running inventory only; blocked UI, missing instance and refusal are distinct", async (t) => {
		const plugin = pilotFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("inspection", context),
		);
		assert.ok(desk);
		const name = "Example Editor",
			identity = "d".repeat(64),
			calls: string[] = [];
		let reply = "";
		const source: Transport = {
			inventoryOnly: true,
			verify() {},
			dispose() {},
			async open() {
				let closed = false;
				return {
					get closed() {
						return closed;
					},
					close() {
						closed = true;
					},
					async send(q) {
						assert.ok(!closed);
						calls.push(q.op);
						if (q.op === "discover")
							return { status: "catalog", entries: [{ name, identity }] };
						if (q.op === "authorize")
							return {
								status:
									reply === "declined" || beforeInspectionIssue(reply)
										? reply
										: "granted",
							};
						if (q.op === "inspect") {
							assert.equal(q.slot, identity);
							closed = true;
							if (reply !== "inspected" && reply !== "empty")
								return { status: reply };
							return {
								status: "listed",
								windows:
									reply === "empty"
										? []
										: [
												{
													ref: randomUUID(),
													width: 710,
													height: 420,
													minimized: false,
												},
											],
							};
						}
						throw Error("must never launch, observe or write");
					},
				};
			},
		};
		desk.bindDirectory(directory(source, () => "b".repeat(64)));
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code =
				tool +
				`const start=await tools.hooty__computer__tools__status({});
     if(start.status!=='needs_grant')return start.status;
     const found=await ask({op:'candidates',intent:'text',query:'Example Editor'});
     const opened=await ask({op:'open',candidate:found.candidates[0].candidate,reason:'只核对现有窗口。'});
     if(opened.status==='opened')return opened.nativeWindows.length?'inspected':'empty';
     return opened.status;`;
			for (reply of [
				"inspected",
				"empty",
				"windowBlocked",
				"windowsUnavailable",
				"documentIdentity",
				"auditBinding",
				"auditOriginalInstance",
				"auditFile",
				"auditAuthority",
				"auditAttachment",
				"noWindow",
				"severalWindows",
				"minimizedWindow",
				"elementOwner",
				"zoomOwner",
				"editorOwner",
				"attributeDenied",
				"instanceUnavailable",
				"declined",
			]) {
				calls.length = 0;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("done"),
				]);
				assert.equal((await h.ask("仅核对已有窗口。", context)).status, "done");
				const result = h.results().at(-1);
				assert.ok(result);
				assert.equal(result.isError, false);
				assert.equal(result.text.trimEnd().split("\n").at(-1), reply);
				if (!["empty", "inspected"].includes(reply)) {
					assert.ok(blocks(reply));
					assert.ok(explain(reply));
					assert.equal(mayResume(reply), false);
				}
				assert.deepEqual(calls, [
					"discover",
					"discover",
					"authorize",
					...([
						"declined",
						"auditBinding",
						"auditOriginalInstance",
						"auditFile",
						"auditAuthority",
					].includes(reply)
						? []
						: ["inspect"]),
				]);
			}
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
