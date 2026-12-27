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
import { runtime } from "../host/runtime.ts";
import { tool } from "./agent-choice.ts";
import { plugin } from "./setup.ts";

// 真实的会话 Worker 和服务端，签名程序用假传输代替，不接触任何应用。
it("real Worker: open an app, enter text, use a menu and read the result back", async () => {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const desk = await until(
			await server.host.registry(runtime, context),
			(x) => !!x,
			within("live", context),
		);
		assert.ok(desk);
		const name = "TextEdit",
			identity = "d".repeat(64),
			window = randomUUID(),
			log: string[] = [];
		let text = "",
			snapshot = "";
		const source: Transport = {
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
						log.push(q.op);
						switch (q.op) {
							case "discover":
								return { status: "catalog", entries: [{ name, identity }] };
							case "authorize":
								return { status: "granted" };
							case "connect":
								return { status: "connected" };
							case "windows":
								return {
									status: "listed",
									windows: [
										{
											ref: window,
											width: 600,
											height: 400,
											minimized: false,
											main: true,
										},
									],
								};
							case "observe":
								snapshot = randomUUID();
								return {
									status: "observed",
									view: {
										window,
										snapshot,
										partial: false,
										nodes: [
											{ parent: -1, role: "window" },
											{
												parent: 0,
												role: "textArea",
												value: text,
												can: ["setText"],
											},
										],
									},
								};
							case "capture":
								return {
									status: "captured",
									picture: { jpeg: "aGk=", width: 300, height: 200, scale: 0.5 },
								};
							case "act":
								if (q.action.kind === "menu")
									return { status: "menu", choices: ["新建", "存储…"] };
								assert.equal(q.snapshot, snapshot);
								assert.ok(q.action.kind === "setText" && q.action.ref === 1);
								text = q.action.text;
								return { status: "verified" };
							default:
								return { status: "released" };
						}
					},
				};
			},
		};
		desk.bindDirectory(directory(source, () => "b".repeat(64)));
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code = `${tool}
const opened=await ask({op:'open',app:'TextEdit',reason:'写购物清单'});
const window=opened.windows[0].window;
const page=await ask({op:'read',app:'TextEdit',window});
const done=await ask({op:'act',app:'TextEdit',window,snapshot:page.snapshot,action:{kind:'setText',ref:1,text:'牛奶\\n鸡蛋'}});
const menu=await ask({op:'act',app:'TextEdit',action:{kind:'menu',path:['文件']}});
const shot=await ask({op:'screenshot',app:'TextEdit',window});
const old=await ask({op:'candidates'}).catch(()=>({status:'rejected'}));
return JSON.stringify([opened.status,done.status,done.screen.includes('牛奶'),menu.choices.length,shot.windowSize.width,!!shot.image,old.status]);`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			assert.equal((await h.ask("写购物清单", context)).status, "done");
			const result = h.results().at(-1);
			assert.ok(result);
			assert.equal(result.isError, false, result.text.slice(0, 400));
			assert.deepEqual(
				JSON.parse(result.text.trimEnd().split("\n").at(-1) ?? ""),
				["opened", "verified", true, 2, 600, true, "rejected"],
			);
			assert.ok(!result.text.includes(identity));
			assert.equal(log.filter((op) => op === "authorize").length, 1);
			assert.deepEqual([h.errors, server.errors], [[], []]);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("real Worker without a signed Mac host: opening an app explains the reason and does nothing", async () => {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			const code = `${tool}
const r=await ask({op:'open',app:'TextEdit',reason:'写清单'});return JSON.stringify([r.status,!!r.message]);`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			await h.ask("写清单", context);
			assert.match(
				h.results().at(-1)?.text ?? "",
				/\["host_unavailable",true\]/,
			);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
});

it("real Worker: the first request names the built-in tool only when the signed host is there", async (t) => {
	for (const hosted of [true, false])
		await t.test(hosted ? "with the host" : "without it", () => prompted(hosted));
});
async function prompted(hosted: boolean) {
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, plugin] },
		context,
	);
	try {
		if (hosted) {
			const desk = await until(
				await server.host.registry(runtime, context),
				(x) => !!x,
				within("live", context),
			);
			desk?.bindDirectory({
				dispose() {},
				lookup: async () => ({ status: "listed", entries: [] }),
			});
		}
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			h.respond([fauxAssistantMessage("done")]);
			await h.ask("写清单", context);
			const shown = h.sections().get("mac_apps") ?? "";
			assert.equal(shown.includes("hooty__computer__tools__native"), hosted);
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
}
