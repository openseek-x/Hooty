// 从选中的消息分叉到独立会话：新会话只继承截至该条的历史和上下文，沿用原会话的共享或私有状态。

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type PiRoamPrincipal,
	type SessionId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ids, refused } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import {
	FAUX,
	type HarnessWorld,
	harnessWorld,
	holdingOf,
	ModelProviderKind,
	PROVIDER,
	SENDER,
	SETTINGS,
} from "../../../test/harness-world.ts";
import { type SessionsServer, sessionsServer } from "../../../test/sessions-server.ts";
import { ROOT_MAIN, SessionFork } from "../contract.ts";
import { serveHistoryTransfer } from "../history-transfer.ts";
import { HistoryTransfer } from "../own.ts";
import { Revisions } from "../revise.ts";
import sessionsFacet from "../server.ts";

const server = { kind: "server" } as const;

describe("session copy admission and creation", () => {
	let s: SessionsServer;
	let original: SessionId;
	let destination: SessionId | undefined;
	let fail = false;
	beforeEach(async () => {
		fail = false;
		destination = undefined;
		s = await sessionsServer(context, [], "recorded", { name: "pi.sessions", facet: sessionsFacet }, (type, id) => {
			if (type !== HistoryTransfer.name) return undefined;
			if (id === original) return { read: async () => null };
			destination = id;
			return {
				finish: async () => {
					if (fail) throw new Error("transfer failed");
				},
			};
		});
		original = await s.session("Original");
	});
	afterEach(() => s.close());

	function copy(principal: PiRoamPrincipal, session = original) {
		return s.n.host.root(
			async (ctx) => {
				const ref = await ctx.get(SessionFork, { session });
				return ref.copy({ name: "Copy", conversation: ROOT_MAIN, entry: ids.entry(123) }, ctx);
			},
			context,
			{ principal },
		);
	}

	it("keeps a shared session shared, as the caller; neither a worker nor an outsider can copy", async () => {
		const ann = await s.n.person("Ann");
		await refused(copy({ kind: "worker", session: original }));
		await refused(copy(ann, await s.session("Secret", { shared: false })));
		const { session } = await copy(ann);
		assert.notEqual(session, original);
		assert.equal(session, destination);
		await s.n.host.root(
			async (ctx) => {
				const place = await ctx.get(Workspace, { workspace: session });
				const info = place.info.value;
				assert.ok(info.present && !info.private);
				assert.equal(info.parent, s.n.pi);
				assert.equal(info.name, "Copy");
				assert.ok(place.setName);
			},
			context,
			{ principal: ann },
		);
		const other = await s.n.person("Other");
		assert.ok((await s.n.granted(other, session, await s.agentOf(session))).includes("read"));
	});

	it("keeps a private session private even when new sessions are shared by default", async () => {
		const ann = await s.n.person("Ann");
		await s.n.role(original, original, { kind: "person", person: ann.person }, "editor");
		await s.n.things.setPrivate({ workspace: original, private: true }, context);
		const { session } = await copy(ann);
		const info = (await s.n.host.get(Workspace, { workspace: session }, context)).info.value;
		assert.ok(info.present && info.private);
		await refused(copy(await s.n.person("Other"), session));
	});

	it("requires Make in the parent even for a source editor", async () => {
		const editor = await s.n.person("Guest", original);
		await assert.rejects(copy(editor));
		assert.equal(destination, undefined);
	});

	it("archives only the new sibling on transfer failure", async () => {
		fail = true;
		await assert.rejects(copy(await s.n.person("Ann")));
		assert.ok(destination);
		const facts = await (await s.n.host.get(Things, {}, context)).factsOf({ rows: [original, destination] }, context);
		assert.deepEqual(
			facts.map((row) => row.row),
			[original],
		);
	});
});

describe("worker history snapshots", () => {
	let w: HarnessWorld;
	beforeEach(async () => {
		w = await harnessWorld(context, {
			facets: [{ name: "pi.sessions", facet: defineFacet((host) => serveHistoryTransfer(host)) }],
			holding: holdingOf({ [ModelProviderKind.name]: [PROVIDER] }),
			settings: SETTINGS,
		});
	});
	afterEach(() => w.close(context));

	it("refuses the raw wire to people and workers, busy sources and interrupted or nonempty targets", async () => {
		const args = { session: w.session, conversation: ROOT_MAIN, transfer: "blocked" };
		for (const principal of [SENDER, { kind: "worker", session: w.session } as const]) {
			await refused(w.host.root(async (ctx) => ctx.get(HistoryTransfer, args), context, { principal }));
		}
		const h = await w.harness(context);
		const root = await h.durable.root(context);
		const gate = Promise.withResolvers<void>();
		FAUX.setResponses([
			async () => {
				await gate.promise;
				return fauxAssistantMessage("done");
			},
		]);
		await root.submit({ type: "input", content: "running" }, context);
		try {
			await w.host.root(
				async (ctx) => {
					const ref = await ctx.get(HistoryTransfer, args);
					await assert.rejects(ref.read({ index: 0, through: ids.entry(1) }, ctx), /busy/);
					await assert.rejects(ref.finish({ count: 1 }, ctx), /interrupted/);
					gate.resolve();
					await h.durable.waitForIdle(ctx);
					await assert.rejects(ref.finish({ count: 0 }, ctx), /already in use/);
				},
				context,
				{ principal: server },
			);
		} finally {
			gate.resolve();
		}
	});

	it("rejects missing and revised messages and never exports the hidden interval before a later selection", async () => {
		const h = await w.harness(context);
		const root = await h.durable.root(context);
		const { hidden, point } = await root.commit(async (tx) => {
			const revisions = await tx.doc(Revisions, root.id);
			const hidden = (await tx.appendEntry(root.id, { kind: INPUT_ENTRY, data: "removed" })).id;
			revisions.ranges.push({ from: hidden, through: hidden });
			const point = (await tx.appendEntry(root.id, { kind: INPUT_ENTRY, data: "selected" })).id;
			await tx.appendEntry(root.id, { kind: INPUT_ENTRY, data: "later" });
			return { hidden, point };
		}, context);
		await w.host.root(
			async (ctx) => {
				const ref = await ctx.get(HistoryTransfer, {
					session: w.session,
					conversation: ROOT_MAIN,
					transfer: "cutoff",
				});
				await assert.rejects(ref.read({ index: 0, through: hidden }, ctx), /invalid fork point/);
				await assert.rejects(ref.read({ index: 0, through: ids.entry(9999) }, ctx), /invalid fork point/);
				const part = await ref.read({ index: 0, through: point }, ctx);
				assert.ok(part);
				assert.deepEqual(
					JSON.parse(part.text).map((entry: { data: string }) => entry.data),
					["selected"],
				);
			},
			context,
			{ principal: server },
		);
	});

	it("copies a paged point-in-time context with images, a reset and edits, without re-running anything", async () => {
		const h = await w.harness(context);
		const target = await h.durable.root(context);
		const source = await h.durable.createConversation({ ownership: { kind: "ownerless" } }, context);
		await source.reset("handoff", context);
		const image = Buffer.alloc(250000, 19).toString("base64");
		const cutoff = await source.commit(async (tx) => {
			const discarded = await tx.appendEntry(source.id, {
				kind: "pi.user",
				model: [{ role: "user", content: "omit me", timestamp: 12 }],
			});
			for (let n = 0; n < 80; n++) await tx.appendEntry(source.id, { kind: "note", data: n });
			return tx.appendEntry(source.id, {
				kind: INPUT_ENTRY,
				model: [{ role: "user", timestamp: 13, content: [{ type: "image", data: image, mimeType: "image/png" }] }],
				edits: [{ target: discarded.id, action: "omit" }],
			});
		}, context);
		const expected = await source.context(context);
		await source.reset("later handoff must not come along", context);
		await w.host.root(
			async (ctx) => {
				const from = await ctx.get(HistoryTransfer, {
					session: w.session,
					transfer: "from",
					conversation: conversationKey(source.id),
				});
				const to = await ctx.get(HistoryTransfer, { session: w.session, transfer: "to", conversation: ROOT_MAIN });
				let count = 0;
				for (;;) {
					const part = await from.read({ index: count, through: cutoff.id }, ctx);
					if (!part) break;
					if (!count) await source.reset("after snapshot", ctx);
					await to.stage(part, ctx);
					count++;
				}
				assert.ok(count >= 4);
				assert.equal((await target.context(ctx)).messages.length, 0);
				await to.finish({ count }, ctx);
			},
			context,
			{ principal: server },
		);
		const copied = await target.context(context);
		assert.deepEqual(copied.messages, expected.messages);
		assert.equal(copied.entries.length, expected.entries.length);
		assert.ok(copied.entries.every((e) => e.conversationId === target.id && e.byTaskId === undefined));
		assert.ok(!JSON.stringify(copied.messages).includes("omit me"));
		assert.ok(JSON.stringify(copied.messages).includes(image));
	});
});
