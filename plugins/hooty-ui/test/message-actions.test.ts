import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	PHONE,
} from "@earendil-works/pi-roam/v1/testing";
import { has, open, q, START } from "./open.ts";

const field = "[data-coding-session] [data-message]";
const removed = "[data-transcript-branches], [data-hooty-fork]";
const own = "[data-transcript-user=own]";
const answer = "[data-transcript-answer-foot]";
const edit = `${own} [data-transcript-action=edit]:not(:disabled)`;

for (const size of [DESKTOP, PHONE]) {
	it(
		`消息操作：当前对话编辑、取消、回退及草稿恢复 (${size === DESKTOP ? "电脑" : "手机"})`,
		{ skip: BROWSER_SKIP },
		async () => {
			const page = await open(size, ["first answer", "second answer"]);
			const b = page.browser;
			const ready = `${has(answer)} && ${has(edit)} && ${has(`${answer} [data-transcript-action=fork]`)}`;
			const draft = `${q(field)}?.textContent === 'draft'`;
			try {
				await page.open("/");
				await b.wait(has(START));
				await b.type(`${START} [data-message]`, "original message");
				await b.click(`${START} [data-composer-send]:not([data-disabled])`);
				await b.wait(ready);
				assert.ok(!(await b.evaluate(has(removed))));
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
				assert.equal(
					await b.evaluate("navigator.clipboard.readText()"),
					"original message",
				);
				await b.click(`${answer} [data-copy-state]`);
				await b.wait(has(`${answer} [data-copy-state=copied]`));
				assert.equal(
					await b.evaluate("navigator.clipboard.readText()"),
					"first answer",
				);
				await b.type(field, "discard this turn");
				await b.click(
					"[data-coding-session] [data-composer-send]:not([data-disabled])",
				);
				await b.wait(
					`${ready} && document.body.innerText.includes('second answer') && document.querySelectorAll('${answer}').length === 2`,
				);
				await b.type(field, "draft");
				const editing = `${has("[data-cancel-edit]")} && ${q(field)}?.textContent === 'original message'`;
				await b.click(edit);
				await b.wait(editing);
				assert.ok(
					await b.evaluate(`${has(answer)} && ${has(own)} && !${has(removed)}`),
				);
				await b.type(field, " discarded");
				await b.click("[data-cancel-edit]");
				await b.wait(`${ready} && ${draft}`);
				assert.ok(
					!(await b.evaluate(`${q(own)}.textContent.includes('discarded')`)),
				);
				await b.click(edit);
				await b.wait(editing);
				await b.type(field, " edited");
				await b.click(
					"[data-coding-session] [data-composer-send]:not([data-disabled])",
				);
				const updated = `${ready} && ${draft} && ${q(own)}?.textContent.includes('edited') && document.querySelectorAll('${own}').length === 1 && document.body.innerText.includes('first answer') && !document.body.innerText.includes('second answer') && document.querySelectorAll('${answer}').length === 1`;
				await b.wait(updated);
				await b.reload();
				await b.wait(updated);
				assert.ok(!(await b.evaluate(has(removed))));
				await b.click(`${own} [data-transcript-action=rewind]`);
				await b.wait(has("[data-things-confirm-go]"));
				await b.escape();
				await b.wait(`!${has("[data-things-confirm-go]")}`);
				assert.ok(await b.evaluate(updated));
				await b.click(`${own} [data-transcript-action=rewind]`);
				await b.click("[data-things-confirm-go]");
				await b.wait(`${draft} && !${has(own)} && !${has(answer)}`);
				await b.reload();
				await b.wait(`${draft} && !${has(own)} && !${has(answer)}`);
				assert.deepEqual(b.errors, []);
			} finally {
				await page.close(context);
			}
		},
	);
}
