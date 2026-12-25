// A branch is a real conversation in this session, not a replay of the visible rows. Only main can
// switch, and only for a person with both Configure and Send. Each branch keeps its own draft.
import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Access,
	CallSplitIcon,
	ErrorLine,
	type Held,
	useAction,
	useHost,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { createContext, useEffect, useMemo, useState } from "react";
import type { Message } from "./chips.tsx";
import styles from "./composer.module.css";
import { conversationDraft, draftStoreOf } from "./draft.ts";
import { messages } from "./messages.ts";

type BranchActions = {
	readonly disabled: boolean;
	readonly make: (entry: EntryId, mode: "fork" | "rewind" | Message) => Promise<void>;
};

const MAIN = ["main"] as const;

export const BranchContext = createContext<BranchActions | undefined>(undefined);

/** One gate for every row, so two simultaneous clicks cannot make two branches. */
export function useBranchActions(
	session: SessionId,
	conversation: ConversationKey,
	feed: Held<typeof AgentConversation>,
	busy: boolean,
) {
	const hold = useSessionAgent(session, MAIN);
	const configure =
		hold.kind === "ready" && hold.held.data.main === conversation ? hold.held.can.configure : undefined;
	const worker = feed.can.send && feed.can.configure;
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const host = useHost();
	const { run, pending } = useAction(worker);
	return useMemo<BranchActions | undefined>(() => {
		if (!worker || !configure || !person) return undefined;
		return {
			disabled: busy || pending,
			make: async (entry, mode) => {
				const result = await run(async (ctx) => {
					const next = await worker.fork({ entry, before: mode !== "fork" }, ctx);
					// Fill before publishing main: even a composer that mounts immediately sees the edit.
					if (typeof mode !== "string")
						draftStoreOf(host, person, conversationDraft(session, next)).takenBack(mode);
					await configure.setMain({ conversation: next, from: conversation }, ctx);
				});
				if (result.kind === "failed")
					draftStoreOf(host, person, conversationDraft(session, conversation)).failed(result.error);
			},
		};
	}, [worker, configure, person, busy, pending, run, host, session, conversation]);
}

/** Re-read on each switch (including one made on another device); no picker for a single branch. */
export function BranchPicker({
	worker,
	configure,
	conversation,
	busy,
}: {
	readonly worker: Access<typeof AgentConversation, "configure">;
	readonly configure: Access<typeof AgentKind.contract, "configure">;
	readonly conversation: ConversationKey;
	readonly busy: boolean;
}) {
	const { t } = useMessages(messages);
	const [keys, setKeys] = useState<readonly ConversationKey[]>([]);
	const { overlap, run, pending, error } = useAction(worker);
	useEffect(() => {
		let active = true;
		void overlap((ctx) => worker.branches(ctx)).then((result) => {
			if (active && result.kind === "done") setKeys(result.value);
		});
		return () => {
			active = false;
		};
	}, [overlap, worker]);
	if (keys.length < 2) return error ? <ErrorLine text={error} /> : null;
	return (
		<div className={styles.branches}>
			<CallSplitIcon />
			<select
				aria-label={t("switchBranch")}
				data-transcript-branches=""
				disabled={pending || busy}
				value={conversation}
				onChange={(event) => {
					const next = keys[event.currentTarget.selectedIndex];
					if (next && next !== conversation)
						void run((ctx) => configure.setMain({ conversation: next, from: conversation }, ctx));
				}}
			>
				{keys.map((key, index) => (
					<option value={key} key={key}>
						{index === 0 ? t("originalBranch") : t("branchNumber", index)}
					</option>
				))}
			</select>
			{error ? <ErrorLine text={error} /> : null}
		</div>
	);
}
