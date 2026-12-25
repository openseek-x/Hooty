// 长会话压缩（Pi #13546）：pi-durable 1.11.0 把摘要的输出限制在 13,107 个 token，思考也算在内。思考强度高时摘要写不完，
// 之后每条消息都失败。`fix-deps.mjs` 去掉这个上限，这里用装好的包检查效果。模型是模拟的，不联网。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const MODEL_LIMIT = 64_000;
/** 思考 15,000 加正文 3,000：超过旧上限，远低于模型自己的上限。 */
const SUMMARY_TOKENS = 18_000;
/** 每条约 25,000 个 token，第 4 条起触发压缩。 */
const LONG = "x".repeat(100_000);

/** 模拟模型。`cutOff()` 为真时摘要总是写不完，否则只在请求给的上限不够时写不完。 */
function fakeModels(cutOff = () => false) {
	const summaries = [];
	const faux = fauxProvider({
		models: [{ id: "faux-1", reasoning: true, contextWindow: 128_000, maxTokens: MODEL_LIMIT }],
	});
	const answer = ({ messages }, options) => {
		if (!JSON.stringify(messages[0]).includes("context summarization assistant")) return fauxAssistantMessage("ok");
		summaries.push({ reasoning: options.reasoning, maxTokens: options.maxTokens });
		return cutOff() || SUMMARY_TOKENS > (options.maxTokens ?? MODEL_LIMIT)
			? fauxAssistantMessage("cut", { stopReason: "length" })
			: fauxAssistantMessage("## Goal\nfull summary");
	};
	faux.setResponses(Array.from({ length: 100 }, () => answer));
	const models = createModels();
	models.setProvider(faux.provider);
	return { models, summaries };
}

/** 打开 `file` 里的会话，思考强度 `high`；返回发一条消息并等结果的函数。 */
async function open(file, models) {
	const harness = await Harness.open(await openNodeSqliteStorage(file), { models, registry: createRegistry() }, ctx);
	const root = await harness.root(ctx, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "high" },
	});
	const say = async (content) => (await root.submit({ type: "input", content }, ctx)).wait(ctx);
	return { say, close: () => harness.close(ctx) };
}

async function sessionFile(t) {
	const folder = await mkdtemp(join(tmpdir(), "hooty-compaction-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	return join(folder, "session.sqlite");
}

it("思考强度高时，长会话压缩后继续回答", async (t) => {
	const { models, summaries } = fakeModels();
	const session = await open(await sessionFile(t), models);
	t.after(session.close);
	for (let i = 1; i <= 7; i++) {
		const settled = await session.say(`${i} ${i <= 5 ? LONG : "short"}`);
		assert.equal(settled.status, "done", `第 ${i} 条：${settled.detail ?? settled.status}`);
	}
	assert.ok(summaries.length > 0, "压缩过");
	for (const request of summaries) assert.deepEqual(request, { reasoning: "high", maxTokens: undefined });
});

it("已经卡住的会话，重新打开后恢复回答", async (t) => {
	let stuck = true;
	const { models } = fakeModels(() => stuck);
	const file = await sessionFile(t);
	const before = await open(file, models);
	let last;
	for (let i = 1; i <= 6; i++) last = await before.say(`${i} ${i <= 5 ? LONG : "short"}`);
	await before.close();
	assert.equal(last.status, "unanswered", "短消息也失败，会话确实卡住了");
	assert.match(last.detail, /Summarization hit the token limit/);

	stuck = false;
	const after = await open(file, models);
	t.after(after.close);
	for (const text of ["7 short", "8 short"]) {
		const settled = await after.say(text);
		assert.equal(settled.status, "done", settled.detail ?? settled.status);
	}
});
