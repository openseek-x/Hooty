// Hooty owns the toolbar. The transcript only supplies the stored input and commands scoped to that entry.
import { CopyButton, IconButton, Message, Tooltip } from "@earendil-works/elanor-react";
import { messages } from "@earendil-works/pi-roam/v1/transcript";
import {
	CallSplitIcon,
	ConfirmPopover,
	EditIcon,
	HistoryIcon,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import type { AnswerFootProps, BranchAction, MessageFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactElement, useRef } from "react";
import { AddReply, TurnByline } from "./bot-paper.tsx";
import styles from "./chat.module.css";
import { TurnWork } from "./shared-panel.tsx";

const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/**
 * An action of an answer's foot, `children`, with `label` as its tooltip on a desktop (a pointer resting on it); none
 * on a phone, where there is no pointer to rest.
 */
function ActionTip({ label, children }: { readonly label: string; readonly children: ReactElement }) {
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

function ForkButton({ branch }: { readonly branch: BranchAction | undefined }) {
	const { t } = useMessages(messages);
	if (!branch) return null;
	return (
		<ActionTip label={t("forkHere")}>
			<IconButton aria-label={t("forkHere")} data-transcript-action="fork" ref={branch.button} onClick={branch.fork}>
				<CallSplitIcon />
			</IconButton>
		</ActionTip>
	);
}

/** Keep the default quote, copy, time and reveal handling. */
export function AnswerActions(props: AnswerFootProps) {
	return (
		<props.BuiltIn
			{...props}
			forkButton={
				<>
					<ForkButton branch={props.branch} />
					<AddReply answer={props.answer} />
				</>
			}
		/>
	);
}

export function SentActions({ input, session, entry }: MessageFootProps) {
	const { t } = useMessages(messages);
	const rewind = useRef<(() => Promise<void>) | undefined>(undefined);
	if (!input) return null;
	const { text, revision, time } = input;
	return (
		<>
			<div className={styles.sentFooter} data-transcript-sent-footer="">
				<TurnByline session={session} entry={entry} />
				{time && (
					<time dateTime={time.dateTime} title={time.label}>
						<TimeAgo at={time.at} relative />
					</time>
				)}
				<Message.Actions className={styles.messageActions} data-transcript-actions="">
					<ForkButton branch={input.branch} />
					{revision && (
						<>
							<ConfirmPopover
								title={t("rewindTitle")}
								text={t("rewindText")}
								act={t("rewindHere")}
								onConfirm={async () => {
									const confirmed = rewind.current;
									rewind.current = undefined;
									await confirmed?.();
								}}
								trigger={
									<IconButton
										aria-label={t("rewindHere")}
										title={t("rewindHere")}
										data-transcript-action="rewind"
										onClickCapture={() => {
											rewind.current = revision.prepareRewind();
										}}
										ref={revision.button}
									>
										<HistoryIcon />
									</IconButton>
								}
							/>
							<ActionTip label={t("editMessage")}>
								<IconButton
									aria-label={t("editMessage")}
									data-transcript-action="edit"
									ref={revision.button}
									onClick={revision.edit}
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
			</div>
			<TurnWork session={session} entry={entry} text={text} />
		</>
	);
}
