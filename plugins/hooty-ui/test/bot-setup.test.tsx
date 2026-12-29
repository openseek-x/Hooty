// 在上游 StrictMode 组件环境里检查重复挂载不会重复注册、发言或采纳。
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { type PrepareSession, StartSessionSetup } from "@earendil-works/pi-roam/v1/web/coding";
import { waitFor } from "@testing-library/dom";
import { BotPicker } from "../bot-picker.tsx";
import { Bots, MAIN, starters, visibleBot } from "../bots.ts";
import { type Progress, planWork } from "../dispatch.ts";
import { DispatchProgress } from "../dispatch-card.tsx";
import { Discussion } from "../room.ts";
import { SessionContent } from "../room-panel.tsx";

function ownerPage() {
	return componentPage({
		as: "owner",
		builtIns: [
			"things",
			"transcript",
			"sessions",
			"mentions",
			"preferences",
			"chrome",
			"layout",
			"coding",
			"providers",
		],
	});
}

it("临时选择只注册一次，换回 Hooty 和离开新会话都会解除注册", async () => {
	const page = await ownerPage();
	const setup = new Set<PrepareSession>();
	page.render(
		<StartSessionSetup.Provider value={setup}>
			<BotPicker where={{ workspace: page.pi }} insert={() => {}} focus={() => {}} />
		</StartSessionSetup.Provider>,
	);
	const click = async (selector: string) => {
		const element = await waitFor(() => {
			const button = document.querySelector<HTMLElement>(selector);
			assert.ok(button);
			return button;
		});
		await page.user.click(element);
	};
	await click("[data-bot-quick=ideas]");
	await waitFor(() => assert.equal(setup.size, 1));
	await click("[data-bot-picker]");
	await click("[data-bot-pick=hooty]");
	await waitFor(() => assert.equal(setup.size, 0));
	await click("[data-bot-quick=plan]");
	await waitFor(() => assert.equal(setup.size, 1));
	page.render(null);
	await waitFor(() => assert.equal(setup.size, 0));
});

it("群聊重挂载后发言、采纳和撤回只生效一次，文稿失败可找回，回执丢失不重复追加", async () => {
	const page = await ownerPage();
	const group = await page.host.root(
		async (ctx) => (await ctx.get(Bots, {})).createRoom({ name: "一起写", bots: [MAIN], model: null }, ctx),
		BACKGROUND_CONTEXT,
	);
	const one = async (selector: string) =>
		waitFor(() => {
			const matched = document.querySelectorAll<HTMLElement>(selector);
			assert.equal(matched.length, 1, selector);
			return matched[0]!;
		});
	const show = async () => {
		page.render(<SessionContent session={group.session} />);
		await page.loaded();
	};
	await show();
	await page.user.type(await one("[data-room-input]"), "明天交初稿");
	await page.user.click(await one("[data-room-send]:not(:disabled)"));
	await one("[data-room-entry=offer]");
	page.render(null);
	await waitFor(() => assert.equal(document.querySelector("[data-bot-room]"), null));
	await show();
	await one("[data-room-entry=post]");
	await one("[data-room-entry=offer]");
	await page.user.click(await one("[data-room-adopt]"));
	await waitFor(() => assert.equal(document.querySelector("[data-room-adopt]"), null));
	page.render(null);
	await waitFor(() => assert.equal(document.querySelector("[data-bot-room]"), null));
	await show();
	await page.user.click(await one("[data-room-paper]"));
	await one("[data-room-note]");
	// 首次提交失败，保留草稿。第二次已写入但未收到回执，再次提交也只写一次。
	await page.user.type(await one("[data-room-append]"), "未保存的段落");
	page.calls.refuse(Discussion, "note", new Error("test: save refused"));
	await page.user.click(await one("[data-room-note-save]:not(:disabled)"));
	await one("[data-error-line]");
	page.render(null);
	await waitFor(() => assert.equal(document.querySelector("[data-bot-room]"), null));
	await show();
	await page.user.click(await one("[data-room-paper]"));
	const draft = await one("[data-room-append]");
	assert.equal((draft as HTMLTextAreaElement).value, "未保存的段落");
	await one("[data-room-note]");
	const saved = page.calls.holdAnswer(Discussion, "note");
	await page.user.click(await one("[data-room-note-save]:not(:disabled)"));
	await saved.answered;
	await one("[data-room-note-save]:disabled");
	saved.refuse(new Error("test: receipt lost"));
	await one("[data-error-line]");
	assert.equal((draft as HTMLTextAreaElement).value, "未保存的段落");
	await page.user.click(await one("[data-room-note-save]:not(:disabled)"));
	await waitFor(() => assert.equal((draft as HTMLTextAreaElement).value, ""));
	assert.equal(document.querySelectorAll("[data-room-note]").length, 2);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(document.querySelector("[data-hooty-bot-dialog]"), null));
	await page.user.click(await one("[data-room-recall]"));
	page.calls.refuse(Discussion, "recall", new Error("test: recall refused"));
	await page.user.click(await one("[data-room-accept=recall]"));
	await one("[data-hooty-bot-dialog] [data-error-line]");
	await one("[data-room-entry=post]");
	const receipt = page.calls.holdAnswer(Discussion, "recall");
	await page.user.click(await one("[data-room-accept=recall]:not(:disabled)"));
	await receipt.answered;
	await one("[data-room-accept=recall]:disabled");
	receipt.release();
	await waitFor(() => assert.equal(document.querySelector("[data-hooty-bot-dialog]"), null));
	assert.equal(document.querySelector("[data-room-entry]"), null);
	assert.deepEqual(page.errors, []);
});

it("派工卡在失败时展开，重挂载不触发重试，只读与提交中禁止重复操作", async () => {
	const page = await ownerPage();
	const steps = planWork("分别给出开场点子和准备清单", starters.map(visibleBot), "personal");
	steps[0] = { ...steps[0]!, state: "done", output: "已保留的成果" };
	steps[1] = { ...steps[1]!, state: "failed" };
	const progress: Progress = { id: "job", attempt: 1, state: "partial", steps, summary: "", choice: "" };
	let calls = 0;
	const retry = () => {
		calls++;
	};
	const button = () => document.querySelector<HTMLButtonElement>("[data-dispatch-action=retry]");
	page.render(<DispatchProgress progress={progress} result="" pending={false} />);
	await page.loaded();
	assert.equal(button(), null);
	assert.match(document.querySelector("[data-dispatch-step=done]")!.textContent, /已保留的成果/);
	page.render(null);
	page.render(<DispatchProgress progress={progress} result="" pending={true} retry={retry} />);
	await page.loaded();
	assert.equal(button()?.disabled, true);
	assert.equal(calls, 0);
	page.render(<DispatchProgress progress={progress} result="" pending={false} retry={retry} />);
	await page.loaded();
	await page.user.click(button()!);
	assert.equal(calls, 1);
	assert.deepEqual(page.errors, []);
});
