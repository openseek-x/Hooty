import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import type { MacAction, MacAnswer, MacRequest } from "../contract.ts";
import type { Permission } from "../host/access.ts";
import { Desk } from "../host/desk.ts";
import { maxApps, outline } from "../host/live.ts";
import type { SurfacePort } from "../host/surface.ts";

type Command = Parameters<SurfacePort["send"]>[0];
const window = randomUUID();
const tab: MacAction = { kind: "key", key: "tab" };

/** 假的签名程序：只记录收到的请求并给出预设回答，不接触任何真实应用。 */
function mac(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "live-"));
	const desk = new Desk(dir);
	t.after(() => {
		desk.dispose();
		rmSync(dir, { recursive: true, force: true });
	});
	const state = {
		decision: "granted" as Permission["status"],
		prompts: 0,
		closed: 0,
		sent: [] as Command[],
		replies: {} as Partial<
			Record<Command["op"], (cmd: Command) => unknown>
		>,
	};
	desk.bindDirectory({
		dispose() {},
		async lookup({ query = "" }) {
			return {
				status: "listed",
				entries: [
					{
						name: query,
						key: { intent: "named", identity: "a".repeat(64) },
						verify() {},
						async authorize(): Promise<Permission> {
							state.prompts++;
							if (state.decision !== "granted")
								return { status: state.decision };
							let closed = false;
							return {
								status: "granted",
								port: {
									get closed() {
										return closed;
									},
									close() {
										if (!closed) state.closed++;
										closed = true;
									},
									async send(cmd) {
										state.sent.push(cmd);
										const reply = state.replies[cmd.op];
										if (reply) return reply(cmd);
										if (cmd.op === "windows")
											return {
												status: "listed",
												windows: [
													{
														ref: window,
														title: "文稿",
														width: 600,
														height: 400,
														minimized: false,
														main: true,
													},
												],
											};
										if (cmd.op === "observe")
											return {
												status: "observed",
												view: {
													window,
													snapshot: randomUUID(),
													partial: false,
													nodes: [{ parent: -1, role: "window" }],
												},
											};
										return { status: cmd.op === "act" ? "sent" : "released" };
									},
								},
							};
						},
					},
				],
			};
		},
	});
	const begin = (run: string) => assert.ok(desk.begin("s", run));
	begin("1");
	const use = (request: MacRequest, run = "1"): Promise<MacAnswer> =>
		desk.mac("s", run, request);
	const open = (app = "TextEdit", run = "1") =>
		use({ op: "open", app, reason: "写一份文稿" }, run);
	const act = (action = tab, run = "1") =>
		use(
			{ op: "act", app: "TextEdit", window, snapshot: randomUUID(), action },
			run,
		);
	const ops = () => state.sent.map((cmd) => cmd.op);
	return { desk, state, begin, use, open, act, ops };
}

it("an app is asked for once; later turns keep the grant until it is revoked", async (t) => {
	const { desk, state, begin, use, open } = mac(t);
	assert.equal((await open()).status, "opened");
	desk.end("s", "1");
	begin("2");
	assert.equal(
		(await use({ op: "windows", app: "textedit" }, "2")).status,
		"listed",
	);
	assert.equal((await open("TextEdit", "2")).status, "opened");
	assert.equal(state.prompts, 1);
	desk.revoke();
	begin("3");
	assert.equal(state.closed, 1);
	assert.equal(
		(await use({ op: "windows", app: "TextEdit" }, "3")).status,
		"needs_open",
	);
});

it("opening an app returns its main window's screen; a failed read still counts as opened", async (t) => {
	const { state, open } = mac(t);
	const first = await open();
	assert.equal(first.status, "opened");
	assert.equal(first.screen, "[0] window");
	assert.ok(first.snapshot);
	state.replies.observe = () => ({ status: "unavailable" });
	const again = await open();
	assert.equal(again.status, "opened");
	assert.equal(again.screen, undefined);
	assert.equal(again.windows?.length, 1);
});

it("nothing reaches an app that was not opened", async (t) => {
	const { state, act } = mac(t);
	assert.equal((await act()).status, "needs_open");
	assert.deepEqual([state.prompts, state.sent], [0, []]);
});

it("a refused app stops this turn: no other app is offered instead", async (t) => {
	const { state, begin, desk, open } = mac(t);
	state.decision = "declined";
	assert.equal((await open()).status, "declined");
	state.decision = "granted";
	assert.equal((await open("Notes")).status, "halted");
	assert.equal(state.prompts, 1);
	desk.end("s", "1");
	begin("2");
	assert.equal((await open("Notes", "2")).status, "opened");
});

it("a refused step stops further actions in this turn but the screen stays readable", async (t) => {
	const { state, use, open, act } = mac(t);
	await open();
	state.replies.act = () => ({ status: "actionDeclined" });
	assert.equal((await act()).status, "actionDeclined");
	state.replies.act = undefined;
	assert.equal((await act()).status, "halted");
	assert.equal(state.sent.filter((cmd) => cmd.op === "act").length, 1);
	assert.equal(
		(await use({ op: "read", app: "TextEdit", window })).status,
		"read",
	);
});

it("an action returns the new screen, so no separate read is needed", async (t) => {
	const { state, open, act, ops } = mac(t);
	await open();
	state.sent.length = 0;
	state.replies.act = () => ({ status: "verified" });
	const answer = await act();
	assert.equal(answer.status, "verified");
	assert.equal(answer.screen, "[0] window");
	assert.ok(answer.snapshot);
	assert.deepEqual(ops(), ["act", "windows", "observe"]);
});

it("repeated keys that stopped early report how many were pressed", async (t) => {
	const { state, open, act } = mac(t);
	await open();
	state.replies.act = () => ({ status: "sent", pressed: 3 });
	assert.equal((await act({ kind: "key", key: "down", times: 9 })).pressed, 3);
	state.replies.act = () => ({ status: "sent" });
	assert.equal("pressed" in (await act()), false);
});

it("a failed re-read never changes the outcome of an action that already happened", async (t) => {
	const { state, open, act } = mac(t);
	await open();
	state.replies.observe = () => {
		throw Error("pipe lost");
	};
	const answer = await act();
	assert.equal(answer.status, "sent");
	assert.equal(answer.screen, undefined);
	state.replies.observe = () => ({ status: "stale" });
});

it("a lost connection during an action is unknown and is not sent again", async (t) => {
	const { state, open, act } = mac(t);
	await open();
	state.replies.act = () => {
		throw Error("pipe lost");
	};
	assert.equal((await act()).status, "unknown");
	assert.equal((await act()).status, "needs_open");
	assert.equal(state.sent.filter((cmd) => cmd.op === "act").length, 1);
});

it("stopping during an action closes that app's connection and reports unknown", async (t) => {
	const { desk, state, open, act } = mac(t);
	await open();
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<unknown>();
	state.replies.act = () => {
		started.resolve();
		return finish.promise;
	};
	const acting = act();
	await started.promise;
	desk.end("s", "1");
	assert.equal(state.closed, 1);
	finish.resolve({ status: "verified" });
	assert.equal((await acting).status, "unknown");
});

it("stopping while the new screen is read still reports the action that happened", async (t) => {
	const { desk, state, open, act } = mac(t);
	await open();
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<unknown>();
	state.replies.observe = () => {
		started.resolve();
		return finish.promise;
	};
	const acting = act();
	await started.promise;
	desk.end("s", "1");
	finish.resolve({ status: "stale" });
	assert.equal((await acting).status, "sent");
});

it("only one request runs at a time", async (t) => {
	const { state, open, act } = mac(t);
	await open();
	const finish = Promise.withResolvers<unknown>();
	state.replies.act = () => finish.promise;
	const acting = act();
	assert.equal((await act()).status, "busy");
	finish.resolve({ status: "sent" });
	assert.equal((await acting).status, "sent");
});

it("a changed screen can be read again; a revoked permission ends the connection", async (t) => {
	const { state, open, act } = mac(t);
	await open();
	state.replies.act = () => ({ status: "stale" });
	assert.equal((await act()).status, "stale");
	assert.equal(state.closed, 0);
	state.replies.act = () => ({ status: "permissionRevoked" });
	assert.equal((await act()).status, "permissionRevoked");
	assert.equal(state.closed, 1);
});

it("the number of open apps is bounded", async (t) => {
	const { open } = mac(t);
	for (let i = 0; i < maxApps; i++)
		assert.equal((await open(`App ${i}`)).status, "opened");
	assert.equal((await open("One More")).status, "too_many_apps");
});

it("the outline keeps refs, contents and state, and folds empty containers", () => {
	const view = {
		window,
		snapshot: randomUUID(),
		partial: true,
		nodes: [
			{ parent: -1, role: "window", label: "购物\n清单" },
			{ parent: 0, role: "group", can: ["contextMenu"] },
			{ parent: 1, role: "textArea", value: "牛奶", can: ["setText"] },
			{ parent: 1, role: "textField", secure: true, frame: [1, 2, 3, 4] },
			{ parent: 0, role: "checkBox", label: "完成", on: false },
		],
	};
	const result = outline(view);
	assert.equal(
		result.screen,
		[
			'[0] window "购物\\n清单"',
			'  [2] textArea = "牛奶" {setText}',
			"  [3] textField @1,2,3,4 password",
			'  [4] checkBox "完成" off',
		].join("\n"),
	);
	assert.equal(result.partial, true);
	assert.throws(() => outline({ ...view, nodes: [{ parent: 0 }] }));
});
