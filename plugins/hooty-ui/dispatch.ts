// 一条发言只对应一份分工。只认现有公开角色，不允许模型决定身份、权限或目的地。
import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	ThingId,
	union,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { hasSignal, outstanding, PAPER_LIMIT, Withdraw } from "./bot-work.ts";
import { MAIN, Participant, PublicBot } from "./bots.ts";
import { hooty } from "./plugin.ts";

const id = str({ min: 1, max: 80 });
const content = str({ max: PAPER_LIMIT });
const stepFields = {
	bot: PublicBot,
	goal: oneOf("ideas", "steps", "plan"),
	state: oneOf("waiting", "running", "done", "failed", "stopped"),
	output: content,
};
const stepV2 = obj({ ...stepFields, task: opt(content) });
const step = obj({ ...stepFields, task: opt(content), pendingEffect: opt(bool()) });
export type Step = Static<typeof step>;
const fields = {
	id,
	attempt: int({ min: 1 }),
	state: oneOf("queued", "running", "stopping", "stopped", "done", "partial", "failed", "withdrawn"),
	steps: arr(step),
	choice: content,
	summary: content,
};
export const Progress = obj(fields);
export type Progress = Static<typeof Progress>;
const assignment = {
	mode: oneOf("personal", "discovery", "reply", "suggestion"),
	owner: PersonId,
	entry: int(),
	question: content,
	answer: id,
	targets: arr(PersonId),
	recipients: arr(str()),
	runner: str(),
};
export const AssignmentV1 = obj({ ...fields, steps: arr(obj(stepFields)), ...assignment });
export const AssignmentV2 = obj({ ...fields, steps: arr(stepV2), ...assignment, reminder: opt(str()) });
export const Assignment = obj({ ...fields, ...assignment, reminder: opt(str()) });
export type Assignment = Static<typeof Assignment>;
export const WorkKey = obj({ session: SessionId, id });
const attempt = { id, attempt: int({ min: 1 }) };
export const Attempt = obj(attempt);
export type Attempt = Static<typeof Attempt>;
export const Action = obj({ ...attempt, action: oneOf("stop", "retry") });
export const Update = obj({
	attempt: int({ min: 1 }),
	runner: str(),
	event: union([
		obj({ kind: oneOf("claim", "cancelling", "stop", "discard", "interrupted") }),
		obj({ kind: oneOf("start"), index: int() }),
		obj({ kind: oneOf("effect"), index: int({ min: -1 }) }),
		obj({ kind: oneOf("result"), index: int(), text: content }),
		obj({ kind: oneOf("pick", "finish", "solo"), text: content }),
	]),
});
export type Update = Static<typeof Update>;
const maybe = union([Assignment, nul()]);
export const WorkItem = hooty.remote("dispatch-item", {
	version: 4,
	params: { session: SessionId, id },
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, thing: ThingId, group: bool(), owner: PersonId, people: arr(PersonId) }),
	state: { view: whileFollowed(union([obj({ progress: Progress, stop: bool(), retry: bool() }), nul()])) },
	methods: { act: method(Action) },
});
export const PersonalDispatch = hooty.remote("personal-dispatch", {
	version: 3,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		read: method(obj({ entry: int({ min: 1 }), shared: opt(bool()), author: PersonId }), maybe),
		prepare: method(
			obj({
				author: PersonId,
				entry: int({ min: 1 }),
				shared: opt(bool()),
				expected: opt(arr(Participant)),
				question: content,
			}),
			maybe,
		),
		withdraw: method(Withdraw),
	},
});
export const RunDispatch = hooty.remote("run-dispatch", {
	version: 4,
	params: { session: SessionId, id },
	hostAddress: () => Server(),
	admission: obj({ owner: PersonId, people: arr(PersonId), group: bool(), thing: ThingId }),
	state: { active: whileFollowed(bool()) },
	methods: { update: method(Update, maybe) },
});
export const StartDispatch = hooty.remote("start-dispatch", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { start: method(Attempt) },
});
export const SPAWN = "pi__subagents__tools__spawn";
export const alone =
	/不用分工|独自完成|不要调用其他|不用派工|不需要(?:分工|派工)|不要找(?:别|其)人|独立完成|自己(?:做|完成|回答)|不要(?:分工|派工|委派|找其他)|不(?:用|要)协作|别(?:派工|分工)|只由你|do (?:it|this) (?:alone|yourself)|do(?:n't| not) delegate/iu;
const explore =
	/开场|開場|点子|點子|备选|備選|创意|創意|构思|構思|想法|想试|想試|灵感|靈感|(?:几个|个|种)(?:方案|方向|思路)|\b(?:ideas?|alternatives?|brainstorm|openings?)\b/iu;
const organize =
	/步骤|步驟|清单|清單|拆解|拆分|排期|挑一|选一|選一|计划|計劃|执行方案|執行方案|流程|安排|\b(?:steps?|checklist|schedule|plan)\b/iu;
const parallel = /同时|并行|两件事|分别|independent|in parallel/iu;
const dependent = /挑(?:出)?一|选(?:出)?一|再(?:把|让|帮|列|按)|根据|基于|从中|pick|choose|then/iu;
// 有明确分隔和两项交付物才分工。优先匹配使用者定义的专长，再按适合的回答方式选人。
const skills = [
	{ pattern: /翻译|翻譯|译成|譯成|translate/iu, approach: "organize" },
	{
		pattern: /核对|核對|审阅|審閱|审核|審核|检查|檢查|校对|校對|评估|評估|审查|審查|review|verify|proofread/iu,
		approach: "ask",
	},
	{ pattern: /比较|比較|对比|對比|分析|研究|利弊|风险|風險|compare|analy[sz]e|risks?/iu, approach: "ask" },
	{
		pattern: /整理|归纳|歸納|摘要|总结|總結|提炼|提煉|提纲|提綱|提取|汇总|彙總|summari[sz]e|extract/iu,
		approach: "organize",
	},
	{ pattern: /写|寫|拟|擬|起草|撰稿|润色|潤色|改写|改寫|文案|草稿|draft|rewrite|write/iu, approach: "explore" },
	{ pattern: explore, approach: "explore" },
	{ pattern: organize, approach: "organize" },
] as const;
function tasks(text: string) {
	const parts = text.split(
		/(?:然后|然後|接着|接著|再|并且|並且|同时|同時|并行|並行|[，,；;\n]|(?:\band\b|\bthen\b|\bnext\b))/iu,
	);
	const items = parts.flatMap((task) => {
		const skill = skills.find((s) => s.pattern.test(task));
		return skill ? [{ skill, task: task.trim() }] : [];
	});
	if (items.length < 2 || items.length > 4 || new Set(items.map((i) => i.skill)).size < 2) return;
	const independent = parallel.test(text) || /同時|並行|并且|並且|\band\b/iu.test(text);
	const sequential = /然后|然後|接着|接著|再|根据|根據|基于|基於|\bthen\b|\bnext\b/iu.test(text);
	if ((!independent && !sequential) || (sequential && items.length !== 2)) return;
	return { items, sequential };
}
export function composite(body: string) {
	if (!body || body.length > PAPER_LIMIT || alone.test(body)) return false;
	const text = outstanding(body).join("\n");
	return (explore.test(text) && organize.test(text)) || !!tasks(text);
}
// 明确交办先于主动跟进。只有表达尚未完成的个人事项时，才等这一轮成功结束后再找活。
export function discovery(text: string) {
	return (
		composite(text) &&
		hasSignal(text) &&
		/我来|我來|明天|没定|沒定|未定|待确认|想试|想試|还要|還要|负责|負責|tomorrow|undecided/iu.test(text) &&
		!/^(?:@|给|給|请|請|帮|幫)|给我|給我|帮我|幫我|列出|做一|能否|可以吗|[?？]|\b(?:please|can you|give me)\b/iu.test(
			text.trim(),
		)
	);
}
export const individual = (mode: Assignment["mode"]) => mode === "personal" || mode === "discovery";
export function planWork(question: string, bots: readonly PublicBot[], mode: Assignment["mode"]): Step[] {
	if (!composite(question) || (!individual(mode) && !bots.some((b) => b.bot === MAIN))) return [];
	const text = outstanding(question).join("\n");
	const parts = tasks(text);
	if (parts && !(explore.test(text) && organize.test(text) && /挑|选|選|choose|pick/iu.test(text))) {
		const available = bots.filter((b) => b.bot !== MAIN);
		const steps: Step[] = [];
		for (const { skill, task } of parts.items) {
			const bot =
				available.find((b) => skill.pattern.test(b.role)) ??
				available.find((b) => b.approach === skill.approach && !steps.some((s) => s.bot.bot === b.bot)) ??
				available.find((b) => b.approach === (skill.approach === "ask" ? "organize" : skill.approach));
			if (!bot || steps.some((s) => s.bot.bot === bot.bot)) return [];
			steps.push({
				bot,
				goal: steps.length && parts.sequential ? "steps" : "plan",
				task,
				state: "waiting",
				output: "",
			});
		}
		return steps;
	}
	const ideas = bots.find((b) => b.bot !== MAIN && b.approach === "explore");
	const plan = bots.find((b) => b.bot !== MAIN && b.approach === "organize");
	const make = (bot: PublicBot, goal: Step["goal"]): Step => ({ bot, goal, state: "waiting", output: "" });
	if (!ideas || !plan) {
		const available = ideas ?? plan;
		return available && mode !== "suggestion" && mode !== "discovery"
			? [make(available, ideas ? "ideas" : "plan")]
			: [];
	}
	const independent = parallel.test(question) && !dependent.test(question);
	return [make(ideas, "ideas"), make(plan, independent ? "plan" : "steps")];
}
export function inRoom(job: Assignment, bots: PublicBot[]) {
	return bots.some((b) => b.bot === MAIN) && job.steps.every((s) => bots.some((b) => b.bot === s.bot.bot));
}
export function newWork(
	origin: Pick<Assignment, "id" | "entry" | "owner" | "mode" | "question" | "targets" | "answer"> & {
		recipients?: string[];
		reminder?: string;
	},
	steps: Step[],
): Assignment {
	return { recipients: [], ...origin, steps, state: "queued", attempt: 1, runner: "", summary: "", choice: "" };
}
export function progress({ id, state, attempt, choice, summary, steps }: Assignment): Progress {
	return { id, state, attempt, choice, summary, steps };
}
export const active = (job: Progress) => job.state === "running" || job.state === "queued";
export const needsCheck = (job: Progress) => !active(job) && job.steps.some((s) => s.pendingEffect);
export const retryable = (job: Progress) => !needsCheck(job) && (job.state === "failed" || job.state === "partial");
export function control(job: Assignment, action: Static<typeof Action>): Assignment | undefined {
	if (job.attempt !== action.attempt || job.id !== action.id) return;
	if (action.action === "stop") {
		if (active(job)) return { ...job, state: "stopping" };
		return;
	}
	if (!retryable(job) || job.mode === "suggestion" || job.mode === "discovery") return;
	return {
		...job,
		attempt: job.attempt + 1,
		runner: "",
		state: "queued",
		summary: "",
		steps: job.steps.map((s) => (s.state === "failed" ? { ...s, state: "waiting" } : s)),
	};
}
export function advance(job: Assignment, { runner, attempt, event }: Update): Assignment | undefined {
	if (job.attempt !== attempt || job.state === "withdrawn" || (!active(job) && job.state !== "stopping")) return;
	if (job.runner && job.runner !== runner) return;
	if (event.kind === "discard")
		return { ...job, state: "withdrawn", question: "", steps: [], choice: "", summary: "" };
	if (event.kind === "cancelling") return { ...job, state: "stopping" };
	if (event.kind === "stop" || job.state === "stopping") {
		if (event.kind !== "stop" && event.kind !== "interrupted") return;
		return {
			...job,
			state: "stopped",
			steps: job.steps.map((s) => (s.state === "done" ? s : { ...s, state: "stopped" })),
		};
	}
	if (event.kind === "claim") return { ...job, state: "running", runner };
	if (event.kind === "interrupted") {
		const steps = job.steps.map((s): Step => (s.state === "done" ? s : { ...s, state: "failed" }));
		return { ...job, state: steps.some((s) => s.state === "done") ? "partial" : "failed", steps };
	}
	if (job.state !== "running") return;
	// 派出可能产生副作用的调用前，在原任务内提交标记。明确取得结果才清除。
	if (event.kind === "effect") {
		const solo = event.index === -1;
		const index = solo ? 0 : event.index;
		if (job.mode !== "reply" || !job.steps[index]) return;
		if (
			solo
				? job.attempt !== 1 || job.steps.some((s) => s.state !== "waiting")
				: job.steps[index]!.state !== "running"
		)
			return;
		return { ...job, steps: job.steps.map((s, i) => (i === index ? { ...s, pendingEffect: true } : s)) };
	}
	if (event.kind === "solo") {
		if (job.mode !== "reply" || job.attempt !== 1 || job.steps.some((s) => s.state !== "waiting")) return;
		return event.text
			? { ...job, state: "done", steps: [], summary: event.text }
			: { ...job, state: "failed", steps: job.steps.map((s) => ({ ...s, state: "failed" })) };
	}
	if (event.kind === "start" || event.kind === "result") {
		const s = job.steps[event.index];
		if (!s) return;
		if (event.kind === "start" && (s.state !== "waiting" || (s.goal === "steps" && !job.choice))) return;
		if (event.kind === "result" && s.state !== "running") return;
		const next: Step =
			event.kind === "start"
				? { ...s, state: "running" }
				: { ...s, state: event.text ? "done" : "failed", output: event.text };
		if (next.state === "done") delete next.pendingEffect;
		return { ...job, steps: job.steps.map((item, i) => (event.index === i ? next : item)) };
	}
	if (event.kind === "pick") {
		if (job.steps[0]?.state !== "done" || job.steps[1]?.goal !== "steps" || job.choice) return;
		return event.text
			? { ...job, choice: event.text }
			: { ...job, steps: job.steps.map((s) => (s.goal === "steps" ? { ...s, state: "failed" } : s)) };
	}
	if (event.kind !== "finish" || job.steps.some((s) => s.state === "running")) return;
	const done = job.steps.filter((s) => s.state === "done");
	// 前置步骤没有产物时，后续步骤不能再启动，也不能在终态里一直显示等待中。
	if (!done.length)
		return { ...job, state: "failed", summary: "", steps: job.steps.map((s) => ({ ...s, state: "failed" })) };
	const state = done.length === job.steps.length && !!event.text ? "done" : "partial";
	// 提醒对象由入群时核验的身份确定。模型输出只能提供正文。
	const prefix = job.reminder ? `${job.reminder}\n\n` : `${job.recipients.map((name) => `@${name}`).join(" ")} · `;
	const summary =
		job.mode === "suggestion" && event.text
			? (prefix + event.text.replace(/(^|[^\w.+-])[@＠](?=\S)/gu, "$1")).slice(0, PAPER_LIMIT)
			: event.text;
	return { ...job, state, summary };
}
