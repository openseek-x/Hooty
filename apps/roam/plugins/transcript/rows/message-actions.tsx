// 消息下方的操作：回答和自己发的消息都有分支、复制，自己发的还有回退和编辑。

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
import { type ReactElement, use } from "react";
import { BranchContext } from "../branches.tsx";
import { saidValue } from "../chips.tsx";
import type { ShownMention } from "../content.ts";
import { messages } from "../messages.ts";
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

export function ForkButton({ entry }: { readonly entry: EntryId }) {
	const branches = use(BranchContext);
	const { t } = useMessages(messages);
	if (!branches) return null;
	return (
		<ActionTip label={t("forkHere")}>
			<IconButton
				aria-label={t("forkHere")}
				data-transcript-action="fork"
				disabled={branches.disabled}
				onClick={() => void branches.make(entry, "fork")}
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
	const branches = use(BranchContext);
	const { t } = useMessages(messages);
	return (
		<Message.Actions className={styles.messageActions} data-transcript-actions="">
			<ForkButton entry={entry} />
			{branches && (
				<>
					<ConfirmPopover
						title={t("rewindTitle")}
						text={t("rewindText")}
						act={t("rewindHere")}
						onConfirm={() => branches.make(entry, "rewind")}
						trigger={
							<IconButton
								aria-label={t("rewindHere")}
								title={t("rewindHere")}
								data-transcript-action="rewind"
								disabled={branches.disabled}
							>
								<HistoryIcon />
							</IconButton>
						}
					/>
					<ActionTip label={t("editMessage")}>
						<IconButton
							aria-label={t("editMessage")}
							data-transcript-action="edit"
							disabled={branches.disabled}
							onClick={() => void branches.make(entry, saidValue(text, mentions))}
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
