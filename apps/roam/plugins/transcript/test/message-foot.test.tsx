// Real stored inputs, including plugin entries. Only a reader's own committed input has message actions.
// roam-test: plugins test/plugins/transcript-probe

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { componentOf } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { present } from "../../../test/world-page.tsx";
import { MessageFoot, type MessageFootProps } from "../contract.web.ts";
import { transcriptPage } from "./transcript-page.tsx";

it("without a MessageFoot contribution the stored message has only its bubble", async () => {
	const world = await transcriptPage({ name: "Plain" }, async () => ({}));
	await (await world.probe()).say({ from: world.reader, text: "hello" }, context);
	world.show();
	const row = await present("[data-transcript-user]");
	await world.page.loaded();
	assert.equal(row.childElementCount, 1);
});

it("MessageFoot receives each stored author, scopes commands to the reader and leaves queued messages alone", async () => {
	const given = new Map<number, Set<MessageFootProps["author"]>>();
	const world = await transcriptPage(
		{
			name: "Authors",
			components: [
				componentOf(MessageFoot, ({ entry, author, input }) => {
					given.set(entry, (given.get(entry) ?? new Set()).add(author));
					return (
						<small data-test-foot="" data-input={input?.text}>
							{author?.name ?? "nobody"}
						</small>
					);
				}),
			],
		},
		async () => ({}),
	);
	const { reader, page } = world;
	const write = await world.probe();
	const mara = { kind: "person", person: ids.person("gone"), name: "Mara" } as const;
	const reviewer = {
		kind: "subagent",
		conversation: ids.conversation("3"),
		name: "reviewer",
		outcome: "answered",
	} as const;
	const ci = { kind: "plugin", plugin: ids.plugin("acme.ci"), name: "CI" } as const;
	await write.say({ from: reader, text: "look" }, context);
	await write.chat({ from: reader, text: "chat" }, context);
	await write.say({ from: mara, text: "look here" }, context);
	await write.chat({ from: mara, text: "at noon" }, context);
	await write.say({ from: reviewer, text: "looks fine" }, context);
	await write.drawn({ from: ci, note: "page", text: "build failed", queued: false }, context);
	await write.say({ text: "continue" }, context);
	await write.foreign({ text: "lunch?", queued: false }, context);
	await write.busy({ on: true }, context);
	await write.queue({ from: reader, text: "later" }, context);
	world.show();
	const rows = () => [...document.querySelectorAll("[data-transcript-user]")];
	await waitFor(() => assert.equal(rows().length, 9));
	await page.loaded();
	assert.deepEqual(
		[...given].sort(([a], [b]) => a - b).map(([, authors]) => [...authors]),
		[[reader], [reader], [mara], [mara], [reviewer], [ci], [undefined], [undefined]],
	);
	assert.deepEqual(
		[...document.querySelectorAll("[data-test-foot][data-input]")].map((el) => el.getAttribute("data-input")),
		["look"],
	);
	const positions = () =>
		rows().map((row) => {
			const bubble = row.firstElementChild!.getBoundingClientRect();
			const foot = row.querySelector("[data-test-foot]")?.getBoundingClientRect();
			if (!foot) return "none";
			assert.ok(foot.top >= bubble.bottom);
			if (Math.abs(foot.right - bubble.right) < 1) return "end";
			if (Math.abs(foot.left - bubble.left) < 1) return "start";
			return "off";
		});
	const expected = ["end", "end", "start", "start", "start", "start", "start", "start", "none"];
	assert.deepEqual(positions(), expected);
	await page.setViewport(PHONE);
	await waitFor(() => assert.ok(matchMedia("(width < 48rem)").matches));
	assert.deepEqual(positions(), expected);
});

it("long unbroken foot text wraps inside a phone's viewport", async () => {
	const world = await transcriptPage(
		{
			name: "Narrow",
			viewport: PHONE,
			components: [componentOf(MessageFoot, () => <small data-test-foot="">{"x".repeat(300)}</small>)],
		},
		async () => ({}),
	);
	await (await world.probe()).say({ from: world.reader, text: "hello" }, context);
	world.show();
	const foot = await present("[data-test-foot]");
	await world.page.loaded();
	const box = foot.getBoundingClientRect();
	assert.ok(box.left >= 0 && box.right <= innerWidth && foot.scrollWidth <= foot.clientWidth);
});
