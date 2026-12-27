import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { TestHarness } from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import type { Answer, NativeRequest } from "../contract.ts";
import { pilot as tool } from "./agent-choice.ts";

// Only the isolated demonstration uses a scripted model. Each decision sees
// the preceding tool result as passed to the next model request. A resume
// request consumes only a target bookmark; it is not a permission decision.
function command(body: string) {
	return fauxAssistantMessage(
		[fauxToolCall("codemode", { code: tool + body })],
		{ stopReason: "toolUse" },
	);
}
function request(q: NativeRequest) {
	return command(`return JSON.stringify(await ask(${JSON.stringify(q)}));`);
}
function previous(h: TestHarness): Answer {
	const last = h.results().at(-1);
	if (last?.tool === "codemode" && !last.isError) {
		try {
			// Code Mode prefixes the one-line result with timing information.
			const result = JSON.parse(last.text.trimEnd().split("\n").at(-1)!);
			if (typeof result?.status === "string") return result;
		} catch {
			/* Truncated or unrecognized tool output cannot drive the next step. */
		}
	}
	return { status: "unknown" };
}
function write(app: string, alreadyOpened = false) {
	return command(`
		const app=${JSON.stringify(app)};
		const finish=status=>JSON.stringify({status});
		const opened=${alreadyOpened ? "{status:'opened'}" : "await ask({op:'open',app})"};
		if(!['opened','already_open'].includes(opened.status))return finish(opened.status);
        const found=await ask({op:'locate',app,operation:'fill'});
		if(!found.match)return finish(found.status==='not_found'?'occupied':found.status);
		const sent=await ask({op:'fill',app,snapshot:found.snapshot,ref:found.match.ref,text:'通用控件测试 🦉'});
		return finish(sent.status);`);
}
// This separate grant check issues no write even if the user approves.
function inspect(app: string, opened = false) {
	return command(`const app=${JSON.stringify(app)};
        const state=${opened ? "{status:'opened'}" : "await ask({op:'open',app})"};
        if(!['opened','already_open'].includes(state.status))return JSON.stringify({status:state.status});
        const result=await ask({op:'windows',app});
        return JSON.stringify({status:result.status==='listed'?'inspected':result.status});`);
}
export function writingTrial(h: TestHarness, inspectOnly = false) {
	const execute = inspectOnly ? inspect : write;
	let occupied = false;
	return async (continuing = false) => {
		if (occupied) return "busy";
		occupied = true;
		let requested: string | undefined;
		let status = "unknown";
		const done = (value: string) => {
			status = value;
			return fauxAssistantMessage("本次隔离测试已结束。");
		};
		try {
			h.respond([
				request(continuing ? { op: "resume" } : { op: "candidates" }),
				() => {
					const result = previous(h);
					if (result.status !== "listed" || !result.candidates)
						return done(result.status);
					const matches = result.candidates.filter((c) =>
						c.name.includes("编辑"),
					);
					if (matches.length !== 1)
						return done(matches.length ? "ambiguous" : "not_found");
					const [target] = matches;
					if (target.app && !target.candidate) return execute(target.app);
					if (!target.candidate || target.app) return done("unknown");
					requested = target.name;
					return request({
						op: "open",
						candidate: target.candidate,
						reason: inspectOnly
							? "本轮验证拒绝路径，请选「拒绝」。如果选择允许，仅检查离线编辑器的窗口，不写入文字。"
							: "在空白编辑区试填一行文字，然后检查内容是否一致。",
					});
				},
				() => {
					const result = previous(h);
					if (!requested || result.status !== "opened")
						return done(result.status);
					if (
						result.targets?.length !== 1 ||
						result.targets[0].name !== requested
					)
						return done("unknown");
					return execute(result.targets[0].app, true);
				},
				() => done(previous(h).status),
			]);
			const settled = await h.ask(
				continuing
					? "已处理，请重新检查并继续隔离演练。"
					: inspectOnly
						? "检查隔离编辑器的窗口，不要输入文字。"
						: "在空白编辑区写一行测试文字并核对结果。",
				context,
			);
			return settled.status === "done" ? status : "unknown";
		} finally {
			occupied = false;
		}
	};
}
