// A copy carries committed history, not submissions, tasks, queues or a live runner. The source fixes
// its immutable upper bound and the revision mask together. Only visible entries cross to the new worker.
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import {
	AssistantEntry,
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId, INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { type Conversation, InboxDoc, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { REVISION_ENTRY, ROOT_MAIN } from "./contract.ts";
import { messages } from "./messages.ts";
import { HISTORY_PART_SIZE, HistoryTransfer } from "./own.ts";
import { Revisions } from "./revise.ts";
import { workEnded } from "./stop.ts";

async function snapshot(source: Conversation, through: EntryId, ctx: Context) {
	const { id } = source;
	const ranges = await source.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		if (live.run || live.compactions?.length || (await tx.doc(InboxDoc, id)).items.length)
			throw invalid("args", "sessions: conversation busy", { message: messages.message("forkBusy") });
		const doc = await tx.doc(Revisions, id);
		// Select by immutable entry ID in this conversation, never by screen position or latest tail.
		const [entry] = (await tx.scanEntries({ conversationId: id, minEntryId: through, maxEntryId: through }, 1)).items;
		const answer = AssistantEntry.is(entry) ? entry.model?.[0] : undefined;
		// Match the transcript's finished answer rows, including text cut short by a token limit.
		const final =
			answer?.role === "assistant" &&
			answer.content.some((part) => part.type === "text" && part.text.trim() !== "") &&
			!answer.content.some((part) => part.type === "toolCall");
		if (
			entry?.id !== through ||
			(entry.kind !== INPUT_ENTRY && !final) ||
			doc.ranges.some((range) => range.from <= through && through <= range.through)
		)
			throw invalid("args", "sessions: invalid fork point", { message: messages.message("revisionChanged") });
		return doc.ranges.map(({ from, through }) => ({ from, through }));
	}, ctx);
	let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
	let done = false;
	let range = 0;
	return async (context: Context) => {
		while (!done) {
			const page = await source.entries({ order: "ascending", maxEntryId: through }, 64, cursor, context);
			cursor = page.next;
			done = cursor === undefined;
			const visible = page.items.filter((entry) => {
				while (range < ranges.length && ranges[range]!.through < entry.id) range++;
				return entry.kind !== REVISION_ENTRY && (range === ranges.length || entry.id < ranges[range]!.from);
			});
			if (visible.length) return JSON.stringify(visible);
		}
		return "";
	};
}

// An earlier compaction may point into a discarded interval. Start at the first surviving entry
// at or after that boundary. Edits targeting discarded entries have nothing left to override.
async function restore(target: Conversation, entries: readonly EntryRecord[], ctx: Context) {
	const { id } = target;
	await target.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		if (
			live.run ||
			live.compactions?.length ||
			(await tx.doc(InboxDoc, id)).items.length ||
			(await tx.latestEntryId(id)) !== undefined
		)
			throw invalid("args", "sessions: copy destination already in use");
		const ids = new Map<EntryId, EntryId>();
		for (const { id: old, kind, model, data, head, edits } of entries) {
			let start: EntryId | "self" | undefined;
			if (head !== undefined) {
				const kept = head === old || ids.has(head) ? head : entries.find((entry) => entry.id >= head)?.id;
				if (kept === undefined || kept > old) throw invalid("args", "sessions: invalid history boundary");
				start = kept === old ? "self" : ids.get(kept);
			}
			const remapped = edits?.flatMap((edit) => {
				const to = ids.get(edit.target);
				return to === undefined ? [] : [{ ...edit, target: to }];
			});
			const written = await tx.appendEntry(id, {
				kind,
				...(model === undefined ? {} : { model }),
				...(data === undefined ? {} : { data }),
				...(start === undefined ? {} : { head: start }),
				...(remapped?.length ? { edits: remapped } : {}),
			});
			ids.set(old, written.id);
		}
	}, ctx);
}

/** Paged, with smaller wire parts even for a single multi-megabyte image. Sequence numbers also
 * make a worker restart or a lost staging object fail closed rather than committing a partial copy. */
export function serveHistoryTransfer(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		HistoryTransfer,
		({ conversation }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const open = async (ctx: Context) => {
				const opened = (await until(harness, (value) => value !== undefined, ctx))!;
				if (opened.closing) throw workEnded();
				const found = await opened.durable.conversation(conversationId(conversation), ctx);
				if (!found) throw invalid("args", "sessions: missing conversation");
				return found;
			};
			let next: Awaited<ReturnType<typeof snapshot>> | undefined;
			let index = 0;
			let page = "";
			const entries: EntryRecord[] = [];
			const check = (at: number) => {
				if (at !== index) throw invalid("args", "sessions: interrupted history transfer");
			};
			return {
				read: async (args, ctx) => {
					check(args.index);
					next ??= await snapshot(await open(ctx), args.through, ctx);
					if (!page) page = await next(ctx);
					if (!page) return null;
					let end = HISTORY_PART_SIZE;
					// Don't split a surrogate pair across two independently encoded messages.
					if (page.charCodeAt(end - 1) >= 0xd800 && page.charCodeAt(end - 1) <= 0xdbff) end--;
					const text = page.slice(0, end);
					page = page.slice(end);
					return { index: index++, text, endOfPage: !page };
				},
				stage: async (part) => {
					check(part.index);
					page += part.text;
					if (part.endOfPage) {
						// Only the server can send a page, directly from another worker's snapshot.
						entries.push(...(JSON.parse(page) as EntryRecord[]));
						page = "";
					}
					index++;
					return null;
				},
				finish: async ({ count }, ctx) => {
					check(count);
					if (page || conversation !== ROOT_MAIN || next)
						throw invalid("args", "sessions: invalid copy destination");
					await restore(await open(ctx), entries, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("sessions: server only")),
		},
	);
}
