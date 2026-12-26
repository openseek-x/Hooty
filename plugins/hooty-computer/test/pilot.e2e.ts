import { it, type TestContext } from "node:test";
import { monitor } from "./monitor.ts";
import type { Action, PanelState } from "../contract.ts";
import { Desk } from "../host/desk.ts";
import assert from "node:assert/strict";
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
	ROOT_CONVERSATION_ID,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { Bridge } from "../host/bridge.ts";
import { scopeOf } from "../host/desk.ts";
import { runtime } from "../host/runtime.ts";
import { legacyFixture, temporary } from "./setup.ts";
import { installPilot } from "./pilot-setup.ts";
import { deliveredFrame } from "./delivered-frame.ts";

const vision = process.env.HOOTY_COMPUTER_VISION === "1";
const mode =
	process.env.HOOTY_COMPUTER_PILOT_TEST === "ax" ? "ax" : "rehearsal";
it("signed pilot: no implicit application grant, wrong target rejected, no fallback on missing TCC", async (t) => {
	const dir = temporary(t);
	installPilot(dir, "ax");
	const bridge = new Bridge(dir, 8500, "ax");
	t.after(() => bridge.close());
	const status = await bridge.send({ op: "preflight" });
	assert.ok(
		["appGrantRequired", "missingSystemPermission"].includes(status.status),
	);
	t.diagnostic(`signed host: ${status.status}`);
	assert.equal((await bridge.send({ op: "observe" })).status, "stopped");
	assert.equal(
		(
			await bridge.send({
				op: "attach",
				mode: "ax",
				target: "unapproved" as never,
			})
		).status,
		"outOfScope",
	);
	if (status.status === "missingSystemPermission") {
		assert.equal(
			(await bridge.send({ op: "attach", mode: "ax", target: "draft-a" }))
				.status,
			status.status,
		);
		assert.equal((await bridge.send({ op: "observe" })).status, "stopped");
		// Verify the plugin also refuses when both the signed profile and the
		// ordinary AppKit executable exist in the same private data directory.
		const desk = new Desk(dir);
		t.after(() => desk.dispose());
		const scope = scopeOf("only", "local");
		desk.begin(scope, "probe");
		assert.equal(desk.owner(scope, { op: "enable" }), "ok");
		for (const op of ["status", "observe"] as const) {
			assert.deepEqual(await desk.invoke(scope, "probe", { op }), {
				status: "missing_system_permission",
			});
		}
		assert.equal(desk.view(scope).text, "");
	}
});

it(`signed pilot ${mode}: real Pi worker discovers controls, edits only A, cancels then confirms one button press`, async (t) => {
	const plugin = legacyFixture(t);
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		installPilot(server.dataDir, mode);
		// Preserve refusal categories on the test side only. Never log form
		// values, snapshots, PNG bytes or raw native diagnostics.
		const send = Bridge.prototype.send;
		t.mock.method(
			Bridge.prototype,
			"send",
			async function (this: Bridge, req: Parameters<Bridge["send"]>[0]) {
				const at = performance.now();
				const result = await send.call(this, req);
				if (
					![
						"listed",
						"ready",
						"observed",
						"verified",
						"captured",
						"pending",
					].includes(result.status)
				) {
					const reason = /^[a-zA-Z]{1,32}$/.test(result.status)
						? result.status
						: "invalid";
					t.diagnostic(
						`native ${req.op}: ${reason} (${Math.round(performance.now() - at)}ms)`,
					);
				}
				return result;
			},
		);
		const desk = await until(
			await server.host.registry(runtime, context),
			(value) => !!value,
			within("pilot service", context),
		);
		assert.ok(desk);
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
			const ask = async (code: string, widths: number[] = []) => {
				let images: { data: string; mimeType: string }[] = [];
				const js = `const see=target=>tools.hooty__computer__tools__observe({target});const act=(snapshot,action)=>tools.hooty__computer__tools__act({snapshot,action});${code}`;
				h.respond([
					fauxAssistantMessage([fauxToolCall("codemode", { code: js })], {
						stopReason: "toolUse",
					}),
					({ messages }) => {
						const reply = messages
							.filter((m) => m.role === "toolResult")
							.at(-1);
						if (reply?.toolName === "codemode")
							images = reply.content.filter((c) => c.type === "image");
						return fauxAssistantMessage([fauxText("done")]);
					},
				]);
				assert.equal((await h.ask("双窗口本机测试", context)).status, "done");
				const result = h
					.results()
					.filter((x) => x.tool === "codemode")
					.at(-1);
				assert.ok(result);
				assert.ok(
					!result.text.includes("iVBOR"),
					"PNG was serialized into tool text",
				);
				assert.equal(result.isError, false, result.text.slice(0, 500));
				assert.equal(
					images.length,
					widths.length,
					"model image count: " + result.text.slice(0, 120),
				);
				for (const [i, width] of widths.entries())
					deliveredFrame(images[i], width, mode === "ax" ? width - 32 : 348);
				return result.text;
			};
			assert.match(await ask(`return await see('draft-a')`), /needs_grant/);
			assert.equal(desk.view(scope).mode, mode);
			assert.equal(desk.owner(scope, { op: "enable" }), "ok");
			const finish = await monitor(t, mode);
			if (process.env.HOOTY_COMPUTER_TREE === "1") {
				const listing = await ask(
					`const r=await tools.hooty__computer__tools__windows({});return r.status==='listed'&&r.inventory.length===2&&!('text' in r)&&!('snapshot' in r)&&!('tree' in r)&&!('image' in r)?'metadata-only':r.status`,
				);
				assert.match(listing, /metadata-only/);
				const shape = await ask(
					`const a=await see('draft-a');return a.tree?.[0].role==='window'&&a.tree.some(n=>n.ref==='body'&&n.role==='textField')&&a.tree.some(n=>n.ref==='submit'&&n.role==='button')&&a.tree.some(n=>n.role==='label')?'structure-ok':a.status`,
				);
				assert.match(shape, /structure-ok/);
				const sized = await ask(
					`const list=()=>tools.hooty__computer__tools__windows({});const old=await see('draft-a');const before=await list();
                    const resize=(s,preset)=>act(s,{kind:'resize',preset});
                    if((await resize(old.snapshot,'wide')).status!=='stale')return 'stale-accepted';
                    const a=await see('draft-a');const wide=await resize(a.snapshot,'wide');if(wide.status!=='verified')return wide.status;
                    const mid=await list();
                    ${
											vision
												? `const resized=await see('draft-a');if(!resized.snapshot)return 'wide-read:'+resized.status;
                        const frame=await tools.hooty__computer__tools__capture({snapshot:resized.snapshot});
                        if(frame.status!=='captured'||frame.window.width!==540||frame.boxes.length!==6)return 'wide-capture:'+frame.status;
                        image(frame.image);`
												: ""
										}
                    const again=await see('draft-a');const compact=await resize(again.snapshot,'compact');const end=await list();
                    const second=r=>r.inventory.find(w=>w.target==='draft-b');const first=r=>r.inventory.find(w=>w.target==='draft-a');
                    if(compact.status!=='verified'||first(mid).width!==540||first(end).width!==380||first(end).height!==first(before).height)return 'size-failed';
                    return second(before).width===second(mid).width&&second(end).width===second(before).width&&second(end).height===second(before).height?'size-and-decoy-ok':'decoy-changed'`,
					vision ? [540] : [],
				);
				assert.match(sized, /size-and-decoy-ok/);
				t.diagnostic(
					"metadata only; structured refs; stale snapshot refused; A wide then compact; B unchanged",
				);
			}
			const first = await ask(
				`const v=await see('draft-b');return {status:v.status,windows:v.windows,controls:v.controls,empty:v.text===''}`,
			);
			assert.match(first, /observed/);
			for (const term of [
				"draft-a",
				"draft-b",
				"textField",
				"button",
				"submit",
				"true",
			])
				assert.ok(first.includes(term), first);
			const result =
				await ask(`const a=await see('draft-a');if(a.status!=='observed')return 'initial-observation:'+a.status;if(a.text!=='')return 'unexpected nonempty draft';
    const write=await act(a.snapshot,{kind:'append',text:'测试 🦉 e\\u0301'});
    const replay=await act(a.snapshot,{kind:'append',text:'duplicate'});
    const b=await see('draft-b');return [write.status,replay.status,b.text===''?'decoy-ok':'mismatch'];`);
			for (const term of ["verified", "stale", "decoy-ok"])
				assert.ok(result.includes(term), result);
			if (vision) {
				const visual = await ask(
					`const shot=snapshot=>tools.hooty__computer__tools__capture({snapshot});
                    const a=await see('draft-a');if(!a.snapshot||a.image)return 'invalid-observation:'+a.status;
                    const v=await shot(a.snapshot);if(v.status!=='captured')return 'capture:'+v.status;
                    if(v.image?.type!=='image'||v.image.mimeType!=='image/png'||!v.image.data.startsWith('iVBOR')||v.text!==undefined||v.snapshot!==undefined)return 'unexpected-output';
                    if(v.boxes.length!==6||v.boxes.some(b=>b.masked!==(b.ref==='body')||!a.tree.some(n=>n.ref===b.ref)))return 'mapping';
                    image(v.image);
                    const reuse=await act(a.snapshot,{kind:'append',text:'must-not-write'});if(reuse.status!=='stale')return 'old-write:'+reuse.status;
                    const old=await shot(a.snapshot);if(old.status!=='stale'||old.image)return 'replay';
                    const other=await see('draft-b');const next=await shot(other.snapshot);if(next.status!=='captured'||next.target!=='draft-b'||next.window.width!==other.window.width)return 'other:'+next.status;
                    image(next.image);
                    const one=await see('draft-a');if(!one.snapshot||one.text!==a.text)return 're-read:'+one.status;
                    const two=await see('draft-b');if(!two.snapshot||two.text!=='')return 'decoy:'+two.status;const changed=await shot(one.snapshot);return changed.status==='stale'&&!changed.image?'masked-only':'stale-capture'`,
					[380, mode === "ax" ? 380 : 400],
				);
				assert.match(visual, /masked-only/);
				assert.ok(!JSON.stringify(desk.view(scope)).includes("iVBOR"));
				t.diagnostic(
					"model input: three PNG blocks (wide A, compact A, B); masked body pixels and title verified; no PNG in text or panel",
				);
				t.diagnostic(
					"explicit A/B PNG; six aligned refs; body masked; no auto image, text, cross-window or replay",
				);
			}
			if (process.env.HOOTY_COMPUTER_INTERACTION === "1") {
				const exercise = await ask(`
                    const a=()=>see('draft-a'), b=()=>see('draft-b');
                    const start=await a();const initial=start.interaction;
                    if(!initial||initial.page!==0||initial.pages!==5||initial.checked||initial.selection!=='normal')return 'initial:'+start.status;
                    for(const ref of ['normal','priority','flag','pages'])if(!start.controls.some(c=>c.ref===ref&&!c.needsConfirmation))return 'missing:'+ref;
                    const choose={kind:'select',ref:'priority'}, check={kind:'check',ref:'flag',checked:true};
                    const up={kind:'scroll',ref:'pages',direction:'up'},down={...up,direction:'down'};
                    if((await act(start.snapshot,up)).status!=='boundary')return 'edge-failed';
                    if((await act(start.snapshot,choose)).status!=='stale')return 'edge-replay';
                    const steps=[[choose,'verified'],[choose,'unchanged'],[check,'verified'],[check,'unchanged'],[down,'verified'],[down,'verified'],[up,'verified']];
                    let n=0;
                    for(const [action,expected] of steps){const v=await a();if(!v.snapshot)return 'read:'+v.status;
                     const r=await act(v.snapshot,action);if(r.status!==expected)return 'step '+n+' '+action.kind+':'+r.status;
                     if((await act(v.snapshot,action)).status!=='stale')return 'replay:'+n;n++;
                    }
                    const selected=await a();const decoy=await b();
                    const ok=(v,selection,checked,page)=>v?.selection===selection&&v.checked===checked&&v.page===page;
                    if(!ok(selected.interaction,'priority',true,1)||selected.text!==start.text||selected.receipt!==0)return 'target-state';
                    if(!ok(decoy.interaction,'normal',false,0)||decoy.text!==''||decoy.receipt!==0)return 'decoy-state';
                    if((await act(selected.snapshot,down)).status!=='stale')return 'window-replay';
                    for(const op of [up,{...check,checked:false},{kind:'select',ref:'normal'}]){const v=await a();const r=await act(v.snapshot,op);if(r.status!=='verified')return 'restore:'+r.status;}
                    return ok((await a()).interaction,'normal',false,0)?'controls-and-viewport-ok':'restore-failed';`);
				assert.match(exercise, /controls-and-viewport-ok/);
				t.diagnostic(
					"selected priority; flag on; pages 0→1→2→1; unchanged, replay and boundary checks; B untouched; A restored",
				);
			}
			for (const approve of [false, true]) {
				const review = Promise.withResolvers<string>();
				const off = desk.watch(() => {
					const current = desk.view(scope).review;
					if (current) review.resolve(current.id);
				});
				const pending = ask(
					`const v=await see('draft-a');return await act(v.snapshot,{kind:'click',ref:'submit'})`,
				);
				const id = await Promise.race([
					review.promise,
					pending.then((result) => {
						throw Error("Missing review " + result);
					}),
				]);
				off();
				const view = desk.view(scope);
				assert.equal(view.receipt, 0);
				assert.equal(view.review?.body, "测试 🦉 e\u0301");
				assert.equal(
					desk.owner(scope, { op: "decide", id, approve }),
					approve ? "approved" : "declined",
				);
				assert.equal(desk.owner(scope, { op: "decide", id, approve }), "stale");
				assert.match(await pending, approve ? /verified/ : /declined/);
			}
			const after = await ask(
				`const b=await see('draft-b');const a=await see('draft-a');return b.receipt===0&&b.text===''&&a.receipt===1&&a.text==='测试 🦉 e\\u0301'?'verified-once':'failed';`,
			);
			assert.match(after, /verified-once/);
			await finish();
			desk.owner(scope, { op: "revoke" });
			assert.match(await ask(`return await see('draft-a')`), /needs_grant/);
			assert.deepEqual([server.errors, h.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

async function pendingAction(
	desk: Desk,
	scope: string,
	run: string,
	snapshot: string,
	action: Action,
) {
	const ready = Promise.withResolvers<NonNullable<PanelState["review"]>>();
	const off = desk.watch(() => {
		const review = desk.view(scope).review;
		if (review) ready.resolve(review);
	});
	try {
		const result = desk.invoke(scope, run, { op: "act", snapshot, action });
		const review = await Promise.race([
			ready.promise,
			result.then((r) => {
				throw Error("Unexpected result before approval: " + r.status);
			}),
		]);
		return { review, result };
	} finally {
		off();
	}
}

it(`signed ${mode}: stop invalidates approval but not the grant or drafts; revoke clears them`, async (t) => {
	const dir = temporary(t);
	installPilot(dir, mode);
	const desk = new Desk(dir);
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "pilot"),
		other = scopeOf("owner", "other");
	desk.begin(scope, "first");
	desk.begin(other, "parallel");
	const see = (run: string) =>
		desk.invoke(scope, run, { op: "observe", target: "draft-a" });
	desk.owner(scope, { op: "enable" });
	assert.equal(desk.view(scope).mode, mode);
	const start = await see("first");
	assert.ok(start.snapshot);
	assert.equal(
		(
			await desk.invoke(scope, "first", {
				op: "act",
				snapshot: start.snapshot,
				action: { kind: "append", text: "固定测试" },
			})
		).status,
		"verified",
	);
	const current = await see("first");
	assert.ok(current.snapshot);
	assert.equal(
		(await desk.invoke(other, "parallel", { op: "observe" })).status,
		"busy",
	);
	const {
		review: { id },
		result: action,
	} = await pendingAction(desk, scope, "first", current.snapshot, {
		kind: "click",
		ref: "submit",
	});
	desk.owner(scope, { op: "stop" });
	assert.equal((await action).status, "stopped");
	assert.equal(desk.owner(scope, { op: "decide", id, approve: true }), "stale");
	assert.equal((await see("first")).status, "stopped");
	desk.begin(scope, "next");
	const next = await see("next");
	assert.equal(next.receipt, 0);
	assert.equal(next.text, "固定测试");
	assert.ok(next.snapshot);
	const {
		review: { id: expired },
		result: click,
	} = await pendingAction(desk, scope, "next", next.snapshot, {
		kind: "click",
		ref: "submit",
	});
	desk.owner(scope, { op: "revoke" });
	assert.equal((await click).status, "stopped");
	assert.equal(
		desk.owner(scope, { op: "decide", id: expired, approve: true }),
		"stale",
	);
	assert.equal(desk.view(scope).text, "");
	assert.equal((await see("next")).status, "needs_grant");
	desk.owner(scope, { op: "enable" });
	assert.equal((await see("next")).status, "stopped");
	desk.begin(scope, "fresh");
	const fresh = await see("fresh");
	assert.equal(fresh.text, "");
	assert.equal(fresh.receipt, 0);
});

it(`signed ${mode}: switching drafts invalidates an overwrite; a new approval replaces only A`, async (t) => {
	const dir = temporary(t);
	installPilot(dir, mode);
	const desk = new Desk(dir);
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "overwrite"),
		run = "edit";
	const see = (target: "draft-a" | "draft-b") =>
		desk.invoke(scope, run, { op: "observe", target });
	const approve = (id: string) =>
		desk.owner(scope, { op: "decide", id, approve: true });
	const initial = "初稿  🦉",
		updated = "修订版 e\u0301";
	assert.equal(desk.owner(scope, { op: "enable" }), "ok");
	assert.equal(desk.begin(scope, run), true);
	const a = await see("draft-a");
	assert.ok(a.snapshot);
	assert.equal(a.text, "");
	assert.equal(
		(
			await desk.invoke(scope, run, {
				op: "act",
				snapshot: a.snapshot,
				action: { kind: "append", text: initial },
			})
		).status,
		"verified",
	);
	for (const switchAway of [true, false]) {
		const before = await see("draft-a");
		assert.equal(before.text, initial);
		assert.ok(before.snapshot);
		const { review, result } = await pendingAction(
			desk,
			scope,
			run,
			before.snapshot,
			{ kind: "replace", text: updated },
		);
		assert.deepEqual(
			[review.kind, review.recipient, review.before, review.body],
			["replace", "draft-a", initial, updated],
		);
		if (switchAway) {
			assert.equal(
				desk.owner(scope, { op: "select", target: "draft-b" }),
				"ok",
			);
			assert.equal((await result).status, "stale");
		} else {
			assert.equal(approve(review.id), "approved");
			assert.equal((await result).status, "verified");
		}
		assert.equal(approve(review.id), "stale");
		const b = await see("draft-b");
		assert.equal(b.text, "");
		assert.equal(b.receipt, 0);
		const after = await see("draft-a");
		assert.equal(after.text, switchAway ? initial : updated);
		assert.equal(after.receipt, 0);
	}
});

// Inject only protocol responses. This test never opens a target or dispatches an action.
it("AX startup: one bounded metadata recheck on stale, never after stop or on a later bind", async (t) => {
	const dir = temporary(t);
	installPilot(dir, "ax");
	const desk = new Desk(dir);
	t.after(() => desk.dispose());
	const scope = scopeOf("owner", "cold");
	let attempts = 0;
	const waiting = Promise.withResolvers<void>();
	t.mock.method(
		Bridge.prototype,
		"send",
		async (req: Parameters<Bridge["send"]>[0]) => {
			if (req.op !== "attach") throw Error("unexpected operation");
			attempts++;
			if (attempts === 4) waiting.resolve();
			return { status: "stale" };
		},
	);
	const see = (run: string) => desk.invoke(scope, run, { op: "observe" });
	desk.owner(scope, { op: "enable" });
	desk.begin(scope, "one");
	assert.equal((await see("one")).status, "stale");
	assert.equal(attempts, 2);
	assert.equal((await see("one")).status, "stale");
	assert.equal(attempts, 3);
	desk.owner(scope, { op: "revoke" });
	desk.owner(scope, { op: "enable" });
	desk.begin(scope, "two");
	const action = see("two");
	await waiting.promise;
	await new Promise((r) => setTimeout(r, 20));
	desk.owner(scope, { op: "stop" });
	assert.equal((await action).status, "stopped");
	assert.equal(attempts, 4);
});

it(
	"capture: held image cannot outlive revocation, and a new grant cannot replay it",
	{ skip: process.env.HOOTY_COMPUTER_VISION !== "1" },
	async (t) => {
		const dir = temporary(t);
		installPilot(dir, mode);
		const desk = new Desk(dir);
		t.after(() => desk.dispose());
		const scope = scopeOf("owner", "capture");
		desk.begin(scope, "first");
		const dummy = { op: "capture" as const, snapshot: "0".repeat(36) };
		assert.deepEqual(await desk.invoke(scope, "first", dummy), {
			status: "needs_grant",
		});
		desk.owner(scope, { op: "enable" });
		const view = await desk.invoke(scope, "first", {
			op: "observe",
			target: "draft-a",
		});
		assert.ok(view.snapshot, view.status);
		const original = Bridge.prototype.send,
			arrived = Promise.withResolvers<void>(),
			resume = Promise.withResolvers<void>();
		t.mock.method(
			Bridge.prototype,
			"send",
			async function (this: Bridge, req: Parameters<Bridge["send"]>[0]) {
				const answer = await original.call(this, req);
				if (req.op === "capture" && answer.status === "captured") {
					arrived.resolve();
					await resume.promise;
				}
				return answer;
			},
		);
		const shot = { op: "capture" as const, snapshot: view.snapshot };
		const pending = desk.invoke(scope, "first", shot);
		await Promise.race([
			arrived.promise,
			pending.then((r) => {
				throw Error("No frame at checkpoint: " + r.status);
			}),
		]);
		desk.owner(scope, { op: "revoke" });
		resume.resolve();
		assert.deepEqual(await pending, { status: "stopped" });
		desk.owner(scope, { op: "enable" });
		desk.begin(scope, "second");
		assert.deepEqual(await desk.invoke(scope, "second", shot), {
			status: "stale",
		});
	},
);

it(
	"capture: discard a real frame in transit on stop, target switch or expiry; never reuse a broken pipe",
	{ skip: !vision },
	async (t) => {
		const dir = temporary(t);
		installPilot(dir, mode);
		const desk = new Desk(dir);
		t.after(() => desk.dispose());
		const scope = scopeOf("owner", "in-transit");
		assert.equal(desk.owner(scope, { op: "enable" }), "ok");
		const send = Bridge.prototype.send,
			clock = performance.now.bind(performance);
		let offset = 0,
			count = 0;
		t.mock.method(performance, "now", () => clock() + offset);
		const cases = ["select", "stop", "expiry", "broken"] as const;
		let state: (typeof cases)[number] = "select";
		t.mock.method(
			Bridge.prototype,
			"send",
			async function (this: Bridge, req: Parameters<Bridge["send"]>[0]) {
				if (req.op !== "capture") return send.call(this, req);
				count++;
				if (state === "broken") return { status: "unavailable" };
				const frame = await send.call(this, req);
				if (frame.status !== "captured") return frame;
				if (state === "expiry") offset += 30_001;
				else if (state === "stop") desk.owner(scope, { op: "stop" });
				else desk.owner(scope, { op: "select", target: "draft-b" });
				return frame;
			},
		);
		for (const [index, reason] of cases.entries()) {
			state = reason;
			assert.ok(desk.begin(scope, reason));
			const view = await desk.invoke(scope, reason, {
				op: "observe",
				target: "draft-a",
			});
			assert.ok(view.snapshot, view.status);
			const op = { op: "capture" as const, snapshot: view.snapshot };
			const result = await desk.invoke(scope, reason, op);
			assert.ok(
				!result.image && !result.boxes && !result.snapshot && !result.text,
			);
			assert.equal(
				result.status,
				reason === "broken"
					? "unavailable"
					: reason === "expiry"
						? "stale"
						: "stopped",
				reason,
			);
			assert.equal(desk.view(scope).allowed, true);
			assert.equal(
				(await desk.invoke(scope, reason, op)).status,
				reason === "select" || reason === "expiry" ? "stale" : "stopped",
			);
			assert.equal(count, index + 1);
			assert.ok(!desk.view(scope).events.some((e) => e.kind === "captured"));
			desk.end(scope, reason);
		}
	},
);
