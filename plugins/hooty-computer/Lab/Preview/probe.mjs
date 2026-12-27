// Only sealed, offline requests. This is the packaged Worker with a
// deterministic test model. No web login, application list, titles or content
// are printed. The test profile contains no grant or authority factory.
import { Socket } from "node:net";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import "@earendil-works/pi-roam/v1/testing/register";
if (
	process.argv.length !== 3 ||
	!["check", "inspect", "fill", "audit"].includes(process.argv[2]) ||
	process.env.HOOTY_COMPUTER_FD !== "4" ||
	process.env.NODE_DISABLE_COMPILE_CACHE !== "1"
) {
	console.log("no_witness");
	process.exit(77);
}
delete process.env.HOOTY_COMPUTER_FD;
const audit = process.argv[2] === "audit";
const inspect = process.argv[2] === "inspect" || audit;
const purpose = audit
	? "仅检查已打开的 Hooty 空白测试窗口的控件结构、标签安全性和编辑能力。不读正文，不启动应用，不执行变更。"
	: "仅核验已运行的文本编辑窗口。不启动应用，不读取标题或文稿，不写入、不保存。";
const socket = new Socket({ fd: 4, pauseOnCreate: true });
const slot = Symbol.for("com.hooty.app.computer.witness");
Object.defineProperty(process, slot, {
	configurable: true,
	value: () => {
		Reflect.deleteProperty(process, slot);
		return socket;
	},
});
const plugin = join(import.meta.dirname, "plugins/hooty-computer");
async function run() {
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, context);
	try {
		const h = await testHarness(server, { plugins: [plugin] }, context);
		try {
			if (process.argv[2] === "fill") {
				const { trial } = await import("./preview-fill.mjs");
				const result = await trial(h);
				return h.errors.length || server.errors.length
					? "worker_failure"
					: result;
			}
			const code = `const native=request=>tools.hooty__computer__tools__native({request});
    const connection=await tools.hooty__computer__tools__status({});
    if(connection.status!=='needs_grant')return connection.status;
    const found=await native({op:'candidates',intent:'text',query:'TextEdit'});
    ${audit ? "if(found.status==='outOfScope')return 'auditDiscovery';" : ""}
    if(found.status!=='listed')return found.status;
    const choices=found.candidates.filter(x=>x.name==='TextEdit'&&x.candidate);
    if(choices.length!==1)return 'blocked';
    ${
			inspect
				? `const opened=await native({op:'open',candidate:choices[0].candidate,reason:${JSON.stringify(purpose)}});
     return opened.status==='opened'&&Array.isArray(opened.nativeWindows)?(opened.nativeWindows.length?'${audit ? "diagnosed" : "inspected"}':'empty'):opened.status;`
				: `return 'listed';`
		}`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);
			if (
				(
					await h.ask(
						inspect ? purpose : "只确认能否发现文本编辑，不启动、不授权。",
						context,
					)
				).status !== "done"
			)
				return "worker_failure";
			const r = h.results().at(-1);
			if (!r || r.isError || h.errors.length || server.errors.length)
				return "worker_failure";
			const value = r.text.trimEnd().split("\n").at(-1);
			return /^[a-zA-Z_]{1,40}$/.test(value) ? value : "blocked";
		} finally {
			await h.close(context);
		}
	} finally {
		await server.close(context);
	}
}
try {
	const result = await run();
	console.log(result);
	process.exitCode =
		result ===
		(process.argv[2] === "fill"
			? "verified_fill"
			: audit
				? "diagnosed"
				: inspect
					? "inspected"
					: "listed")
			? 0
			: 79;
} catch {
	console.log("worker_failure");
	process.exitCode = 79;
} finally {
	socket.destroy();
}
