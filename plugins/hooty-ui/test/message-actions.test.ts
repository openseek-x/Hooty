import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

const field = "[data-coding-session] [data-message]";
const branch = "[data-transcript-branches]";
const own = "[data-transcript-user=own]";
const answer = "[data-transcript-answer-foot]";
const fork = "[data-transcript-action=fork]:not(:disabled)";

for (const size of [DESKTOP, PHONE]) {
	it(
		`消息操作：分支、回退和编辑保留原对话及草稿 (${size === DESKTOP ? "电脑" : "手机"})`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size, ["first answer", "edited answer"]);
			const b = page.browser;
			const ready = (count: number) => `${q(branch)}?.options.length === ${count} && ${has(field)}`;
			const original = async () => {
				await b.evaluate(
					`(() => { const select = ${q(branch)}; select.selectedIndex=0; select.dispatchEvent(new Event('change', {bubbles: true})); })()`,
				);
				await b.wait(
					`${q(branch)}?.selectedIndex === 0 && ${has(`${answer} ${fork}`)} && ${q(field)}?.textContent.includes('draft')`,
				);
			};
			try {
				await page.open("/");
				await b.wait(has(START));
				await b.type(`${START} [data-message]`, "original message");
				await b.click(`${START} [data-composer-send]:not([data-disabled])`);
				await b.wait(has(`${answer} ${fork}`));
				assert.deepEqual(
					await b.evaluate(
						`Array.from(${q(own)}.querySelectorAll('[data-transcript-action]'), e=>e.dataset.transcriptAction)`,
					),
					["fork", "rewind", "edit", "copy"],
				);
				await b.call("Browser.grantPermissions", {
					browserContextId: b.context,
					origin: new URL(await b.evaluate<string>("location.href")).origin,
					permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
				});
				await b.click(`${own} [data-transcript-action=copy]`);
				await b.wait(has(`${own} [data-copy-state=copied]`));
				assert.equal(await b.evaluate("navigator.clipboard.readText()"), "original message");
				await b.click(`${answer} [data-copy-state]`);
				await b.wait(has(`${answer} [data-copy-state=copied]`));
				assert.equal(await b.evaluate("navigator.clipboard.readText()"), "first answer");
				await b.type(field, "draft");
				await b.click(`${answer} ${fork}`);
				await b.wait(`${ready(2)} && ${has(answer)}`);
				assert.equal(await b.evaluate(`${q(field)}.textContent`), "");
				await original();
				await b.click(`${own} ${fork}`);
				await b.wait(`${ready(3)} && ${has(own)} && !${has(answer)}`);
				await original();
				await b.click(`${own} [data-transcript-action=rewind]`);
				await b.wait(has("[data-things-confirm-go]"));
				await b.escape();
				await b.wait(`!${has("[data-things-confirm-go]")}`);
				assert.equal(await b.evaluate(`${q(branch)}.selectedIndex`), 0);
				await b.click(`${own} [data-transcript-action=rewind]`);
				await b.click("[data-things-confirm-go]");
				await b.wait(`${ready(4)} && !${has(own)}`);
				assert.equal(await b.evaluate(`${q(field)}.textContent`), "");
				await original();
				await b.click(`${own} [data-transcript-action=edit]`);
				await b.wait(`${ready(5)} && !${has(own)} && ${q(field)}.textContent.includes('original message')`);
				await b.type(field, " edited");
				await b.click("[data-coding-session] [data-composer-send]:not([data-disabled])");
				await b.wait(has(`${answer} ${fork}`));
				await b.reload();
				await b.wait(`${ready(5)} && ${q(own)}?.textContent.includes('edited')`);
				await original();
				assert.ok(!(await b.evaluate(`${q(own)}.textContent.includes('edited')`)));
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}
