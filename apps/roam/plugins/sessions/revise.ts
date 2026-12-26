// Durable entries are immutable. Keep the original IDs for links, and commit the model's omissions,
// the visible ranges and (for Edit) the new input together, on the existing conversation.
import type { ContextEdit, EntryDraft, InputSubmissionDraft, Observer } from "@earendil-works/pi-durable";
import { type Context, forbidden, invalid, type PersonId } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type Conversation,
	type ConversationId,
	defineDoc,
	InboxDoc,
	LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ChatDoc } from "./chat.ts";
import { REVISION_ENTRY, type RevisedRange, type Revision } from "./contract.ts";
import { messages } from "./messages.ts";
import { sessionsPlugin } from "./plugin.ts";

// The view is windowed: a direct link or a page of older entries may not include the revision marker.
export const Revisions = defineDoc<{ ranges: RevisedRange[] }>({
	kind: sessionsPlugin.id("revisions"),
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ ranges: [] }),
	checkpointWhen: () => true,
});

export async function observeRevisions(
	open: OpenHarness,
	id: ConversationId,
	observer: Observer<Readonly<{ ranges: RevisedRange[] }>>,
	ctx: Context,
) {
	const found = await open.durable.observeDoc(Revisions, id, observer, ctx);
	if (found) return found;
	await open.durable.commit(async (tx) => {
		await tx.doc(Revisions, id);
	}, ctx);
	return (await open.durable.observeDoc(Revisions, id, observer, ctx))!;
}

export function revise(
	conversation: Conversation,
	{ entry, through }: Revision,
	person: PersonId,
	input: InputSubmissionDraft | { type: "write"; requestId: string },
	ctx: Context,
) {
	const { id } = conversation;
	return conversation.commit(async (tx) => {
		const requestId = input.requestId!;
		const existing = await tx.submissionByRequest(id, requestId);
		if (existing) return existing.id;
		if ((await tx.conversation(id))?.owner) throw forbidden("sessions: cannot revise a subagent");
		const live = await tx.doc(LiveDoc, id);
		if (live.run || live.compactions?.length || (await tx.doc(InboxDoc, id)).items.length)
			throw invalid("args", "sessions: conversation busy", { message: messages.message("revisionBusy") });
		const doc = await tx.doc(Revisions, id);
		if (
			(await tx.latestEntryId(id)) !== through ||
			doc.ranges.some((range) => entry >= range.from && entry <= range.through)
		)
			throw invalid("args", "sessions: conversation changed", { message: messages.message("revisionChanged") });
		const query = { conversationId: id, minEntryId: entry, order: "ascending" as const };
		let page = await tx.scanEntries(query, 128);
		const target = page.items[0];
		const author = inputAuthor(target);
		if (target?.id !== entry || target.kind !== INPUT_ENTRY || author?.kind !== "person" || author.person !== person)
			throw forbidden("sessions: only the sender can revise this message");
		const edits: ContextEdit[] = [];
		let crossedHead = false;
		for (;;) {
			for (const item of page.items) {
				if (item.head !== undefined) crossedHead = true;
				if (item.model?.length) edits.push({ target: item.id, action: "omit" });
			}
			if (!page.next) break;
			page = await tx.scanEntries(query, 128, page.next);
		}
		// A summary or reset in the discarded suffix is not the new baseline. Restore the previous
		// head and its summary (or the start of history), not a summary of the messages just removed.
		let baseline: Pick<EntryDraft, "head" | "model"> = {};
		if (crossedHead) {
			const before = { conversationId: id, maxEntryId: entry };
			let older = await tx.scanEntries(before, 128);
			for (;;) {
				const head = older.items.find((item) => item.head !== undefined);
				if (head) {
					baseline = { head: head.head, ...(head.model ? { model: head.model } : {}) };
					break;
				}
				if (!older.next) {
					baseline = { head: older.items.at(-1)!.id };
					break;
				}
				older = await tx.scanEntries(before, 128, older.next);
			}
		}
		const chat = await tx.doc(ChatDoc, id);
		chat.items = [];
		chat.heard = chat.next - 1;
		delete live.runFailure;
		delete live.compactionFailure;
		const range = { from: entry, through };
		doc.ranges = doc.ranges.filter((previous) => previous.through < entry);
		doc.ranges.push(range);
		// Admission reads tables and must precede appendEntry. Generation only starts after commit.
		const sent = input.type === "input" ? await conversation.admit(tx, { ...input, whenBusy: "reject" }) : undefined;
		const marker = await tx.appendEntry(id, { kind: REVISION_ENTRY, data: range, edits, ...baseline });
		if (sent !== undefined) return sent;
		return (
			await tx.createSubmission({ type: "write", requestId, conversationId: id, status: "done", entry: marker.id })
		).id;
	}, ctx);
}
