// Offline bridge for one live model selection. Never a permission channel:
// no task payload, code, native paths, decisions or free-form input accepted.
// The separate signed helper still requires the person's two native decisions.
import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";

const location = "@PREVIEW_TURN@";
const validToken = (s) =>
	typeof s === "string" &&
	/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
function choose(dir, expected) {
	const path = join(dir, "answer");
	const input = lstatSync(path, { throwIfNoEntry: false });
	if (!input) return undefined;
	if (!input.isFile()) return false;
	const fd = openSync(
		path,
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		const st = fstatSync(fd);
		if (
			!st.isFile() ||
			st.nlink !== 1 ||
			(st.mode & 0o077) !== 0 ||
			st.uid !== process.getuid() ||
			st.size !== expected.length
		)
			return false;
		const buf = Buffer.alloc(128);
		return (
			readSync(fd, buf) === expected.length &&
			buf.subarray(0, expected.length).equals(Buffer.from(expected))
		);
	} finally {
		closeSync(fd);
	}
}
export async function selectField(dir) {
	if (!dir.startsWith("/") || resolve(dir) !== dir) return false;
	mkdirSync(dir, { mode: 0o700 });
	const turn = randomUUID();
	writeFileSync(
		join(dir, "offer.tmp"),
		JSON.stringify({ turn, role: "textArea", empty: true, operation: "fill" }),
		{ mode: 0o600, flag: "wx" },
	);
	renameSync(join(dir, "offer.tmp"), join(dir, "offer"));
	const until = performance.now() + 45000;
	while (performance.now() < until) {
		const reply = choose(dir, `fill ${turn}\n`);
		if (reply !== undefined) return reply;
		await delay(80);
	}
	return false;
}
const prelude = `const ask=request=>tools.hooty__computer__tools__native({request});`;
const call = (code) =>
	fauxAssistantMessage([fauxToolCall("codemode", { code: prelude + code })], {
		stopReason: "toolUse",
	});
const stop = () => fauxAssistantMessage("done");
const last = (h) => {
	const r = h.results().at(-1);
	if (!r || r.isError) return "worker_failure";
	return r.text.trimEnd().split("\n").at(-1);
};
const initial = `const connection=await tools.hooty__computer__tools__status({});
if(connection.status!=='needs_grant')return connection.status;
const found=await ask({op:'candidates',intent:'text',query:'TextEdit'});
if(found.status!=='listed')return found.status;
const choices=found.candidates.filter(x=>x.name==='TextEdit'&&x.candidate);
if(choices.length!==1)return 'blocked';
const opened=await ask({op:'open',candidate:choices[0].candidate,reason:'仅在已打开的 Hooty 空白测试文稿内填写一行测试文字并回读，不执行保存。'});
if(opened.status!=='opened')return opened.status;
if(opened.nativeWindows.length!==1||opened.nativeWindows[0].minimized||opened.targets.length!==1)return 'wrong_window';
const app=opened.targets[0].app,window=opened.nativeWindows[0].ref;
const observation=await ask({op:'observe',app,window});
if(observation.status!=='observed')return observation.status;
const fields=observation.surface.nodes.filter(n=>n.role==='textArea');
if(fields.length!==1||fields[0].empty!==true||fields[0].operation!=='fill'||!fields[0].ref||observation.surface.nodes.filter(n=>n.ref).length!==1)return 'no_editor';
return JSON.stringify({app,window});`;

// Reobserve the same native window and original field after a model turn.
// Never keep an old snapshot alive or extend the 30s review deadline.
function change(app, window) {
	return `const app=${JSON.stringify(app)},window=${JSON.stringify(window)};
 const before=await ask({op:'find',app,window,role:'textArea',operation:'fill'});
 if(before.status!=='found')return before.status;
 if(before.match.empty!==true||!before.match.ref||!before.snapshot)return 'no_editor';
 const sent=await ask({op:'fill',app,snapshot:before.snapshot,ref:before.match.ref,text:'Hooty 后台写入测试 🦉'});
 if(sent.status!=='verified')return sent.status;
 const after=await ask({op:'observe',app,window});
 if(after.status!=='observed'||after.surface.nodes.some(n=>n.ref))return 'postcheck_failed';
 const fields=after.surface.nodes.filter(n=>n.role==='textArea');
 return fields.length===1&&fields[0].empty===false?'verified_fill':'postcheck_failed';`;
}
export async function trial(h, dir = location) {
	let dispatched = false,
		reason = "blocked";
	h.respond([
		call(initial),
		async () => {
			const first = last(h);
			if (!first?.startsWith("{")) {
				if (/^[a-zA-Z_]{1,40}$/.test(first) && first !== "verified_fill")
					reason = first;
				return stop();
			}
			const { app, window } = JSON.parse(first);
			if (!validToken(app) || !validToken(window) || app === window)
				return stop();
			if (!(await selectField(dir))) {
				reason = "no_selection";
				return stop();
			}
			dispatched = true;
			return call(change(app, window));
		},
		stop(),
	]);
	if (
		(
			await h.ask(
				"在指定的空白测试文稿里写入一行测试文字并核对，不保存。",
				context,
			)
		).status !== "done"
	)
		return dispatched ? "unknown" : "worker_failure";
	if (!dispatched) return reason;
	const result = last(h);
	return /^[a-zA-Z_]{1,40}$/.test(result) ? result : "unknown";
}
