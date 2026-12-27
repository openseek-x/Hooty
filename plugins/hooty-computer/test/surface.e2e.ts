import assert from "node:assert/strict";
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
	fauxText,
	fauxToolCall,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { scopeOf } from "../host/desk.ts";
import { runtime } from "../host/runtime.ts";
import { choose, pilot as tool } from "./agent-choice.ts";
import { monitor } from "./monitor.ts";
import { registerPilot } from "./native-setup.ts";
import { pilotFixture } from "./setup.ts";
import { provision, upstreamEditor } from "./surface-port.ts";

const external = process.env.HOOTY_COMPUTER_NATIVE_TEST === "native-ax-test";
// The identical script runs on both targets. No application or window names,
// preselected positions, expected widget IDs, or per-target action branches.
const perform = `
const inventory=access;
const results=[];
for(const [ordinal,{app}] of inventory.targets.entries()){
    const live=access.status==='opened'?access:await ask({op:'open',app});
    if(live.status!=='opened') return 'open:'+ordinal+':'+live.status;
    const before=await ask({op:'locate',app,operation:'fill',...(label?{label}:{})});
    const window=before.windowRef;
    const inspect=()=>ask({op:'observe',app,window});
    if(!before.match||!before.snapshot)return 'binding:'+before.status;
    const {snapshot}=before;
    const {ref,role}=before.match;
    const change={op:'fill',app,ref,snapshot,text:'通用测试 🦉 e\\u0301'};
    const sent=await ask(change);if(sent.status!=='verified')return 'write:'+sent.status;
    if((await ask(change)).status!=='stale')return 'replay';
    const after=await inspect();if(!after.surface)return 'read:'+after.status;
    if(after.surface.nodes.some(n=>n.operation==='fill')||!after.surface.nodes.some(n=>n.role===role&&n.empty===false))return 'state mismatch';
    results.push('verified:'+role);
}
return results.sort().join(' ');`;

// This remains a separate real editor check, not a synthetic success. Some
// AppKit versions return .failure for the upstream editor's AXDescription.
// Demand a *specific* pre-write stop in that case. If the label is readable,
// the exact original fill and readback test must pass instead.
if (!external)
	it("upstream Boop: verify the edit or prove a label failure blocked all writes", async (t) => {
		const plugin = pilotFixture(t);
		const server = await testServer(
			{ plugins: [TEST_MODEL_PROVIDER, plugin] },
			context,
		);
		try {
			const desk = await until(
				await server.host.registry(runtime, context),
				(v) => !!v,
				within("surface registry", context),
			);
			assert.ok(desk);
			const steps: string[] = [];
			desk.registerNative(
				"上游编辑器",
				() => {
					const port = upstreamEditor();
					return {
						close: port.close,
						async send(command) {
							steps.push(command.op);
							return port.send(command);
						},
					};
				},
				undefined,
				async () => ({ status: "granted" }),
			);
			const h = await testHarness(server, { plugins: [plugin] }, context);
			try {
				const code =
					tool +
					choose("上游编辑器", "仅在隔离上游编辑器中验证空白多行字段。") +
					`const label=undefined;const outcome=await (async()=>{${perform}})();
 if(outcome!=='binding:labelUnavailable')return outcome;
 const later=await ask({op:'candidates'});return outcome+':'+later.status;`;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("done"),
				]);
				assert.equal(
					(await h.ask("独立检查上游离线编辑器，无法确认字段就停止。", context))
						.status,
					"done",
				);
				const response = h.results().at(-1);
				assert.ok(response);
				assert.equal(response.isError, false, response.text.slice(0, 180));
				const outcome = response.text.trimEnd().split("\n").at(-1);
				if (outcome === "binding:labelUnavailable:stopped") {
					assert.deepEqual(steps, ["windows", "windows", "observe"]);
					t.diagnostic(
						"Boop: cannot read an advertised label. Inspection stopped; no write or fallback. This is NOT a successful editor write.",
					);
				} else {
					assert.equal(outcome, "verified:textArea");
					assert.equal(steps.filter((x) => x === "fill").length, 1);
					t.diagnostic(
						"Boop: accessible labels; verified exactly one blank fill.",
					);
				}
				assert.deepEqual([h.errors, server.errors], [[], []]);
			} finally {
				await h.close(context);
			}
		} finally {
			await server.close(context);
		}
	});

it("one real Pi Worker, same native calls for unrelated layouts and roles; no preselected target", async (t) => {
		const plugin = pilotFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(v) => !!v,
			within("surface registry", context),
		);
		assert.ok(desk);
		const decisions: string[] = [];
		let accept = false;
		const simulated: import("../host/access.ts").Authorize = async (
			name,
			reason,
		) => {
			decisions.push(name);
			assert.equal(name, reason.includes("多行") ? "离线编辑器" : "随机表单");
			return { status: accept ? "granted" : "declined" };
		};
		const { form, editor } = external
			? registerPilot(desk, simulated)
			: provision(desk, simulated);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const run = async (
				body: string,
				task = "只在获准的临时应用中测试通用原生控件",
			) => {
				const code = tool + body;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage([fauxText("done")]),
				]);
				assert.equal((await h.ask(task, context)).status, "done");
				const response = h
					.results()
					.filter((r) => r.tool === "codemode")
					.at(-1);
				assert.ok(response);
				assert.equal(response.isError, false, response.text.slice(0, 350));
				assert.doesNotMatch(
					response.text,
					/preserve-me|never-return-this|\/Users\/|Contents\/MacOS|AXIdentifier/,
				);
				return response.text;
			};
			const grants = "return (await ask({op:'apps'})).status";
			assert.match(await run(grants), /needs_grant/);
			assert.deepEqual(desk.view(scope).nativeApps, []);
			const writing =
				choose("编辑", "在空白多行编辑区写入测试文字并回读。") +
				"const label=undefined;";
			const formTask =
				choose("表单", "在表单的对照栏试填并核对结果。") +
				"const label='对照';";
			assert.match(await run(writing + perform), /declined/);
			assert.deepEqual(desk.view(scope).nativeApps, []);
			accept = true;
			const report = await monitor(t, external ? "ax" : "rehearsal");
			t.after(async () => {
				await report();
			});
			assert.match(await run(writing + perform), /verified:textArea/);
			const only = await run(
				"return (await ask({op:'apps'})).targets.map(t=>t.name)",
			);
			assert.match(only, /离线编辑器/);
			assert.doesNotMatch(only, /随机表单/);
			assert.match(
				await run(writing + "return (await ask({op:'open',app})).status"),
				/already_open/,
			);
			assert.equal(decisions.length, 2);
			assert.match(await run(formTask + perform), /verified:textField/);
			assert.equal(decisions.length, 3);
			t.diagnostic(
				"Worker selected one candidate per task, waited for a simulated local decision, continued in the same turn, reused the grant and rejected replay.",
			);
			const blocked =
				choose("表单", "查看表单中的复选框。") +
				`
                const before=await ask({op:'locate',app,operation:'check'});
                if(!before.match)return before.status;
                const pause=await tools.hooty__computer__tools__request_user({reason:'请先核对表单中的选项。'});
                const stopped=await ask({op:'check',app,snapshot:before.snapshot,ref:before.match.ref,checked:true});
                return [pause.status,pause.message,stopped.status].join('/');`;
			assert.match(await run(blocked), /needs_user.*本人处理.*stopped/);
			const toggle = `const checkpoint=await ask({op:'resume'});
                if(checkpoint.candidates?.length!==1||!checkpoint.candidates[0].app)return 'lost target:'+checkpoint.status;
                const [{app}]=checkpoint.candidates;
                const found=await ask({op:'locate',app,operation:'check'});
                if(!found.match||found.match.checked!==false)return 'invalid before:'+found.status;
                const res=await ask({op:'check',app,snapshot:found.snapshot,ref:found.match.ref,checked:true});if(res.status!=='verified')return res.status;
                const next=await ask({op:'observe',app,window:found.windowRef});
                return next.surface?.nodes.some(n=>n.operation==='check'&&n.checked)?'checked':'mismatch:'+next.status;`;
			assert.match(
				await run(toggle, "已经解决，继续核对并勾选该选项。"),
				/checked/,
			);
			assert.equal(decisions.length, 3);
			t.diagnostic(
				"Cross-window lookup, manual blocker and new-turn resume verified: old action stopped; new observation required; no repeated prompt.",
			);
			assert.equal(desk.owner(scope, { op: "revoke_native", app: form }), "ok");
			const remaining = await run(
				"return (await ask({op:'apps'})).targets.map(t=>t.name)",
			);
			assert.match(remaining, /离线编辑器/);
			assert.doesNotMatch(remaining, /随机表单/);
			assert.equal(
				desk.owner(scope, { op: "revoke_native", app: editor }),
				"ok",
			);
			assert.match(await run(grants), /needs_grant/);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});
