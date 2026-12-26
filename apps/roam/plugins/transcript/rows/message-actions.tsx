// 消息下方的操作：回答和自己发的消息都能从这里分叉和复制，自己发的还有回退和编辑。

import { CopyButton, IconButton, Message, Tooltip } from "@earendil-works/elanor-react";
import type { EntryId } from "@earendil-works/pi-durable";
import {
	CallSplitIcon,
	ConfirmPopover,
	EditIcon,
	HistoryIcon,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactElement, use, useRef } from "react";
import { saidValue } from "../chips.tsx";
import type { ShownMention } from "../content.ts";
import { messages } from "../messages.ts";
import { RevisionContext } from "../revision.ts";
import styles from "./rows.module.css";

/**
 * A press on an action of an answer's foot leaves the focus where it is (the composer: on a phone the keyboard stays
 * up, which a copy would close), and the button does not keep it. Both the pointer's press and the mouse's: iOS moves
 * the focus at the mouse event it makes after a tap, which a pointer's leaves alone. A key still presses the button
 * when it has the focus.
 */
export const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/**
 * An action of an answer's foot, `children`, with `label` as its tooltip on a desktop (a pointer resting on it); none
 * on a phone, where there is no pointer to rest.
 */
export function ActionTip({ label, children }: { readonly label: string; readonly children: ReactElement }) {
	const narrow = useNarrowViewport();
	return (
		<Tooltip.Root disabled={narrow}>
			<Tooltip.Trigger render={children} />
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** Fork is distinct from clipboard Copy and in-place Edit: the new session includes this entry. */
export function ForkButton({ entry }: { readonly entry: EntryId }) {
	const actions = use(RevisionContext);
	const { t } = useMessages(messages);
	if (!actions?.canFork) return null;
	return (
		<ActionTip label={t("forkHere")}>
			<IconButton
				aria-label={t("forkHere")}
				data-transcript-action="fork"
				ref={actions.button}
				onClick={() => void actions.ready()?.fork?.(entry)}
			>
				<CallSplitIcon />
			</IconButton>
		</ActionTip>
	);
}

/** Committed inputs only. Copy the original words, not the sender block or the expanded mentions. */
export function SentActions({
	entry,
	text,
	mentions,
}: {
	readonly entry: EntryId;
	readonly text: string;
	readonly mentions: readonly ShownMention[];
}) {
	const actions = use(RevisionContext);
	const { t } = useMessages(messages);
	const askedAt = useRef<EntryId | undefined>(undefined);
	return (
		<Message.Actions className={styles.messageActions} data-transcript-actions="">
			<ForkButton entry={entry} />
			{actions && (
				<>
					<ConfirmPopover
						title={t("rewindTitle")}
						text={t("rewindText")}
						act={t("rewindHere")}
						onConfirm={async () => {
							// Never rewind past a message received while the question was open.
							const live = actions.ready();
							if (live && live.through === askedAt.current) await live.rewind(entry);
						}}
						trigger={
							<IconButton
								aria-label={t("rewindHere")}
								title={t("rewindHere")}
								data-transcript-action="rewind"
								onClickCapture={() => {
									askedAt.current = actions.ready()?.through;
								}}
								ref={actions.button}
							>
								<HistoryIcon />
							</IconButton>
						}
					/>
					<ActionTip label={t("editMessage")}>
						<IconButton
							aria-label={t("editMessage")}
							data-transcript-action="edit"
							ref={actions.button}
							onClick={() => actions.ready()?.edit(entry, saidValue(text, mentions))}
						>
							<EditIcon />
						</IconButton>
					</ActionTip>
				</>
			)}
			<ActionTip label={t("copyMessage")}>
				<CopyButton
					value={text}
					aria-label={t("copyMessage")}
					copiedLabel={t("copied")}
					data-transcript-action="copy"
					onPointerDown={keepFocus}
					onMouseDown={keepFocus}
				/>
			</ActionTip>
		</Message.Actions>
	);
}
