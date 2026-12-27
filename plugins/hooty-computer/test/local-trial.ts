// Explicit human trial only. No web client or automated approval. The only
// targets of this build are the two scratch UIs sealed in its signed bundle.
import {
	BACKGROUND_CONTEXT as context,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testServer,
	testHarness,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { scopeOf } from "../host/desk.ts";
import { runtime } from "../host/runtime.ts";
import { createInterface } from "node:readline/promises";
import { explain } from "../host/interrupt.ts";
import { pilotFixture } from "./setup.ts";
import { permissionPilot } from "./native-setup.ts";
import { writingTrial } from "./native-trial.ts";
// 演练结束时进程退出，隔离插件随之清理。
const plugin = pilotFixture({ after: (fn) => void process.once("exit", () => void (fn as () => void)()) });
const inspectOnly = process.argv.includes("--inspect");
if (process.argv.slice(2).some((a) => !["--inspect", "--wait"].includes(a)))
	throw Error("invalid trial options");
const server = await testServer(
	{ plugins: [TEST_MODEL_PROVIDER, plugin] },
	context,
);
try {
	const desk = await until(
		await server.host.registry(runtime, context),
		(v) => !!v,
		within("local host", context),
	);
	if (!desk) throw Error("isolated host unavailable");
	const broker = permissionPilot();
	broker.register(desk);
	const h = await testHarness(server, { plugins: [plugin] }, context);
	const scope = scopeOf(h.session, String(ROOT_CONVERSATION_ID));
	// Record only fixed result codes. Never log native references, the
	// request, reason, field data, application list or window contents.
	let last = "";
	const trace: string[] = [];
	const detach = desk.watch(() => {
		const event = desk.view(scope).events[0];
		if (!event || last === `${event.at}:${event.kind}`) return;
		last = `${event.at}:${event.kind}`;
		if (
			[
				"listed",
				"granted",
				"declined",
				"expired",
				"missing_system_permission",
				"panel_not_visible",
				"opened",
				"found",
				"verified",
				"unknown",
				"stopped",
				"permission_unavailable",
				"connection_lost",
			].includes(event.kind)
		) {
			trace.push(event.kind);
			console.log("step:", event.kind);
		}
	});
	let revoked: boolean;
	try {
		console.log(
			`隔离演练：${inspectOnly ? "只检查窗口，不写入。" : "试填一行合成文字并回读。"}仅本人可操作 macOS 或 Hooty 原生授权弹窗；如需系统授权，请只核对 Hooty ${broker.version === "0.5.1" ? "Consent" : "Access"} Pilot ${broker.version}，不要授权终端或 Node。`,
		);
		const run = writingTrial(h, inspectOnly);
		let status = await run();
		// No automatic retry or synthetic approval. A human can ask to
		// continue after a missing OS permission, never after a denial or
		// unknown dispatch. Both permission checks remain mandatory.
		if (
			status === "missing_system_permission" &&
			process.argv.includes("--wait") &&
			process.stdin.isTTY
		) {
			console.log(status, explain(status));
			const input = createInterface({
				input: process.stdin,
				output: process.stdout,
			});
			const answer = await input
				.question(
					"待本人确认已处理后输入 resume 重新检查，其他输入或超时退出（不代表授权）：",
					{ signal: AbortSignal.timeout(540000) },
				)
				.catch(() => "")
				.finally(() => input.close());
			if (answer !== "resume") status = "stopped";
			else status = await run(true);
		}
		const steps = trace.join("/");
		if (
			status === "verified" &&
			(inspectOnly ||
				!steps.endsWith("granted/opened/found/verified") ||
				trace.filter((x) => x === "verified").length !== 1)
		)
			throw Error("inconsistent write evidence");
		if (
			status === "declined" &&
			(desk.view(scope).allowed ||
				!steps.endsWith("declined") ||
				trace.some((x) =>
					["granted", "opened", "found", "verified"].includes(x),
				))
		)
			throw Error("unexpected activity after refusal");
		if (h.errors.length || server.errors.length)
			throw Error("isolated Worker reported an error");
		console.log(
			status,
			status === "verified"
				? "已写入空白输入框并回读一致。"
				: status === "inspected"
					? "已检查窗口，未写入。"
					: (explain(status) ?? "未完成；请检查当前状态。不会自动重试。"),
		);
	} finally {
		detach();
		desk.revoke();
		revoked = !desk.view(scope).allowed;
		await h.close(context);
	}
	if (!revoked) throw Error("trial grant retained");
	console.log("closed: no active grant");
} finally {
	await server.close(context);
}
