import type { EntryId } from "@earendil-works/pi-durable";
import { type PersonId, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type Held, slotOf, useAction, useHost, useMe } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { createContext, useMemo, useSyncExternalStore } from "react";
import type { Message } from "./chips.tsx";
import { conversationDraft, draftStoreOf } from "./draft.ts";
import { transcriptWeb } from "./web-plugin.ts";

type Actions = {
	readonly through: EntryId;
	readonly disabled: boolean;
	readonly rewind: (entry: EntryId) => Promise<void>;
	readonly edit: (entry: EntryId, message: Message) => void;
};
const MAIN = ["main"] as const;
export const RevisionContext = createContext<Actions | undefined>(undefined);

// The row and composer may live in separate React trees. Share only the target; editing uses
// its own temporary draft so a late upload from a cancelled edit can't land in a subsequent edit.
type Editing = { entry: EntryId; through: EntryId; requestId: string; pending: boolean };
const EditingSlot = transcriptWeb.pageSlot<Editing | undefined>("editing-message", { initial: undefined });
function revisionDraft(draft: string, requestId: string) {
	return `${draft}/${requestId}/revision`;
}
export function useEditing(person: PersonId | undefined, draft: string) {
	const slot = slotOf(useHost(), EditingSlot, `${person}:${draft}`);
	const editing = useSyncExternalStore(slot.subscribe, slot.read);
	return { slot, editing, editDraft: editing ? revisionDraft(draft, editing.requestId) : draft };
}

export function useRevisionActions(
	session: SessionId,
	conversation: ConversationKey,
	feed: Held<typeof AgentConversation>,
	busy: boolean,
	through: EntryId | undefined,
) {
	const hold = useSessionAgent(session, MAIN);
	const configure =
		hold.kind === "ready" && hold.held.data.main === conversation ? hold.held.can.configure : undefined;
	const worker = feed.can.send && feed.can.configure;
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const host = useHost();
	const draft = conversationDraft(session, conversation);
	const { slot, editing } = useEditing(person, draft);
	const { run, pending } = useAction(worker);
	return useMemo<Actions | undefined>(() => {
		if (!worker || !configure || !person || through === undefined) return undefined;
		return {
			through,
			disabled: busy || pending || !!editing,
			edit: (entry, message) => {
				const requestId = uuidv7();
				const store = draftStoreOf(host, person, revisionDraft(draft, requestId));
				store.takenBack(message);
				slot.set({ entry, through, requestId, pending: false });
			},
			rewind: async (entry) => {
				const result = await run((ctx) => worker.revise({ entry, through, requestId: uuidv7() }, ctx));
				if (result.kind === "failed") draftStoreOf(host, person, draft).failed(result.error);
			},
		};
	}, [worker, configure, person, through, busy, pending, editing, host, slot, run, draft]);
}
