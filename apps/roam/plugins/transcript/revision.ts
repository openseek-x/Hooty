// 在当前对话里编辑、回退，或从选中的消息分叉到新会话：消息行和输入框共用的状态与操作。

import type { EntryId } from "@earendil-works/pi-durable";
import { mayMake, type PersonId, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type AgentConversation, SessionFork, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Held,
	slotOf,
	useAction,
	useHeld,
	useHost,
	useLinks,
	useMe,
	useMessages,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { createContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Message } from "./chips.tsx";
import type { BranchAction, SentInput } from "./contract.web.ts";
import { conversationDraft, draftStoreOf } from "./draft.ts";
import { messages } from "./messages.ts";
import { transcriptWeb } from "./web-plugin.ts";

type Actions = {
	readonly through: EntryId;
	readonly disabled: boolean;
	readonly fork: ((entry: EntryId) => Promise<void>) | undefined;
	readonly rewind: (entry: EntryId) => Promise<void>;
	readonly edit: (entry: EntryId, message: Message) => void;
};
const INFO = ["info"] as const;
const NONE = [] as const;
const MAIN = ["main"] as const;
// A committed row only needs to render again when its available commands change. The live
// conversation head is read on a press, and a busy change only toggles native buttons.
type Commands = {
	readonly canFork: boolean;
	readonly button: (node: HTMLButtonElement | null) => (() => void) | undefined;
	readonly ready: () => Actions | undefined;
};
export const RevisionContext = createContext<Commands | undefined>(undefined);

/** Give a renderer authority over one entry only, never the writable feed or the draft store. */
export function branchAction(actions: Commands | undefined, entry: EntryId | undefined): BranchAction | undefined {
	if (!actions?.canFork || entry === undefined) return undefined;
	return { button: actions.button, fork: () => void actions.ready()?.fork?.(entry) };
}

export function revisionAction(
	actions: Commands | undefined,
	entry: EntryId,
	message: () => Message,
): SentInput["revision"] {
	if (!actions) return undefined;
	return {
		button: actions.button,
		edit: () => actions.ready()?.edit(entry, message()),
		prepareRewind: () => {
			const through = actions.ready()?.through;
			if (through === undefined) return undefined;
			return async () => {
				const live = actions.ready();
				if (live?.through === through) await live.rewind(entry);
			};
		},
	};
}

function useCommands(actions: Actions | undefined) {
	const current = useRef(actions);
	const buttons = useMemo(() => new Set<HTMLButtonElement>(), []);
	const allowed = actions !== undefined;
	const canFork = actions?.fork !== undefined;
	useLayoutEffect(() => {
		const changed = current.current?.disabled !== actions?.disabled;
		current.current = actions;
		if (changed) for (const button of buttons) button.disabled = actions?.disabled ?? true;
	}, [actions, buttons]);
	return useMemo<Commands | undefined>(() => {
		if (!allowed) return undefined;
		return {
			canFork,
			button: (node) => {
				if (!node) return;
				buttons.add(node);
				node.disabled = current.current?.disabled ?? true;
				return () => {
					buttons.delete(node);
				};
			},
			ready: () => (current.current?.disabled ? undefined : current.current),
		};
	}, [allowed, canFork, buttons]);
}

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

// One hold and one pending gate for every fork button in the transcript. A late result still
// appears in the sidebar but doesn't navigate away from a different session.
function useFork(session: SessionId, conversation: ConversationKey, person: PersonId | undefined) {
	const place = useWorkspace(person ? session : undefined, INFO);
	const info = place.kind === "ready" ? place.held.data.info : undefined;
	const above = useWorkspace(info?.parent ?? undefined, NONE);
	const makes = useWatch(above.kind === "ready" ? above.held.can.present?.makes : undefined);
	const canMake = makes !== undefined && mayMake(makes, SessionWorkspace);
	const hold = useHeld(SessionFork, canMake ? { session } : undefined, NONE);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { run, pending } = useAction(held);
	const { t } = useMessages(messages);
	const links = useLinks();
	const host = useHost();
	const here = useRef(false);
	useLayoutEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	const fork = useMemo(() => {
		if (!held || !info?.present || !person) return undefined;
		const name = t("forkName", info.name)
			.slice(0, 200)
			.replace(/[\uD800-\uDBFF]$/, "");
		return async (entry: EntryId) => {
			const result = await run((ctx) => held.plain.copy({ conversation, entry, name }, ctx));
			if (result.kind === "done" && here.current) links.open({ kind: "workspace", workspace: result.value.session });
			if (result.kind === "failed")
				draftStoreOf(host, person, conversationDraft(session, conversation)).failed(result.error);
		};
	}, [held, info, person, t, run, conversation, session, links, host]);
	return { fork, pending };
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
	const { fork, pending: copying } = useFork(session, conversation, worker && configure ? person : undefined);
	const actions = useMemo<Actions | undefined>(() => {
		if (!worker || !configure || !person || through === undefined) return undefined;
		return {
			through,
			fork,
			disabled: busy || pending || copying || !!editing,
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
	}, [worker, configure, person, through, busy, pending, copying, fork, editing, host, slot, run, draft]);
	return useCommands(actions);
}
