// 分栏由会话宿主管理。回复行与文稿可以在不同的 React 树里，只共享当前页面、本人的编辑内容。
import { Button, CopyButton, IconButton, TextArea } from "@earendil-works/elanor-react";
import { type PersonId, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ConfirmPopover,
	DescriptionIcon,
	ErrorLine,
	type Held,
	plugin,
	slotOf,
	useAction,
	useHeld,
	useHost,
	useMe,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import {
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";
import { Invite } from "./bot-library.tsx";
import s from "./bot-work.module.css";
import { addToDraft, afterSave, type Edit, joinPaper, Notebook, PAPER_LIMIT, type Paper } from "./bot-work.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import { SharedDesk } from "./shared-work.ts";

const web = plugin(hooty.name);
export const PaperPane = web.sidePart<undefined>("paper");
const names = web.pageSlot<Readonly<Record<number, string>>>("bot-bylines", { initial: {} });
const attribution = ["bylines"] as const;
export function TurnByline({ session, entry }: { session: SessionId; entry: number }) {
	const me = useMe();
	const { t } = useMessages(messages);
	const [byEntry] = usePageSlot(names, me?.kind === "person" ? keyOf(me.person, session) : undefined);
	const name = byEntry[entry];
	return name ? (
		<span className={s.truncate} title={name} data-bot-byline="">
			{t("workAnswered")} {name}
		</span>
	) : null;
}

export const jointEdits = web.pageSlot<{ open: boolean; request: string; text: string; last?: string } | undefined>(
	"shared-edits",
	{ initial: undefined },
);
export const writeFields = ["write"] as const;
const target = web.pageSlot<{ part: string; session: SessionId; shared: boolean } | undefined>("paper-target", {
	initial: undefined,
});
const edits = web.pageSlot<Edit | undefined>("paper-edits", { initial: undefined });
const reading = ["access", "paper"] as const;
export const scope = ["access"] as const;
const keyOf = (person: PersonId, session: SessionId) => `${person}:${session}`;

/** 只有会话宿主知道回复所在区域，不能用前台路由推断写入目标。 */
function PaperCommands({ session }: SideCommandsProps<undefined>) {
	const side = useSessionSide();
	const host = useHost();
	const me = useMe();
	const hold = useHeld(Notebook, { session }, scope);
	const part = me?.kind === "person" ? keyOf(me.person, session) : undefined;
	const access = hold.kind === "ready" ? hold.held.data.access : undefined;
	const shared = useHeld(SharedDesk, access === null ? { session } : undefined, writeFields);
	const joint = shared.kind === "ready" && shared.held.data.write;
	const attributionHold = useHeld(Notebook, access ? { session } : undefined, attribution);
	const bylines = attributionHold.kind === "ready" ? attributionHold.held.data.bylines.rows : undefined;
	const area = side?.area;
	const revoked = hold.kind === "unavailable" || access === null;
	// 禁止写入仍可预览。只在离开共享范围或失去读权时清掉这份会话草稿。
	const clearJoint = hold.kind === "unavailable" || !!access || (access === null && shared.kind === "unavailable");
	// 一次订阅整个会话的署名。消息脚注按不可变条目查找，不逐行请求目录。
	useLayoutEffect(() => {
		if (!part || !bylines?.length) return;
		const labels = slotOf(host, names, part);
		labels.set(Object.fromEntries(bylines.map((item) => [item.entry, item.name])));
		return () => labels.remove();
	}, [host, part, bylines]);
	useLayoutEffect(() => {
		if (!part || !area) return;
		if (revoked) slotOf(host, edits, part).remove();
		if (clearJoint) slotOf(host, jointEdits, part).remove();
		if (!access?.write && !joint) return;
		const to = slotOf(host, target, area);
		to.set({ part, session, shared: joint });
		return () => to.remove();
	}, [area, host, part, session, access?.write, revoked, joint, clearJoint]);
	return null;
}
export function PaperLink() {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	if (!side) return null;
	return (
		<Button
			type="button"
			hierarchy="tertiary"
			density="compact"
			data-bot-paper=""
			iconStart={<DescriptionIcon />}
			onClick={() => side.open(PaperPane)}
		>
			{t("paperMine")}
		</Button>
	);
}

export function AddReply({ answer }: { answer: { key: string; markdown: string } }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const host = useHost();
	const [where] = usePageSlot(target, side?.area);
	if (!where || !side) return null;
	const { part, session } = where;
	const label = t(where.shared ? "roomAdd" : "paperAdd");
	const add = () => {
		if (where.shared) {
			slotOf(host, jointEdits, part).set((previous) =>
				previous?.last === answer.key
					? { ...previous, open: true }
					: {
							open: true,
							request: uuidv7(),
							text: joinPaper(previous?.text ?? "", answer.markdown),
							last: answer.key,
						},
			);
			return;
		}
		slotOf(host, edits, part).set((previous) => addToDraft(previous, answer));
		side.open(PaperPane);
	};
	return (
		<>
			<IconButton
				aria-label={label}
				title={label}
				data-transcript-action={where.shared ? "shared-paper" : "paper"}
				onClick={add}
			>
				<DescriptionIcon />
			</IconButton>
			{!where.shared && <Invite icon source={{ session, excerpt: answer.markdown }} />}
		</>
	);
}

export function useEdits(session: SessionId) {
	const me = useMe();
	return usePageSlot(edits, me?.kind === "person" ? keyOf(me.person, session) : undefined);
}
function Editor({
	session,
	held,
	paper,
	write,
}: {
	session: SessionId;
	held: Held<typeof Notebook, typeof reading>;
	paper: Paper;
	write: boolean;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [edit, set] = useEdits(session);
	const editor = useRef<HTMLTextAreaElement>(null);
	const selection = () => {
		const field = editor.current!;
		return field.selectionStart === field.selectionEnd
			? field.value
			: field.value.slice(field.selectionStart, field.selectionEnd);
	};
	const text = edit?.kind === "append" ? joinPaper(paper.text, edit.text) : (edit?.text ?? paper.text);
	const revision = edit?.kind === "edit" ? edit.revision : paper.revision;
	const dirty = edit !== undefined && text !== paper.text;
	const conflict = dirty && revision !== paper.revision;
	const full = text.length > PAPER_LIMIT;
	const canSave = write && dirty && !conflict && !full && !action.pending;
	const state = dirty ? (edit.last ? "paperStaged" : "paperDirty") : "paperSaved";
	const save = async () => {
		if (!canSave) return;
		// 提交前固定本次的完整正文。保存回执和新版文稿的到达顺序不影响后续追加。
		const submitted: Edit = { ...edit, kind: "edit", text, revision };
		set(submitted);
		const result = await action.run((ctx) => held.plain.save({ text, revision }, ctx));
		if (result.kind === "done") set((current) => afterSave(current, submitted, result.value));
	};
	return (
		<section className={s.paper} aria-label={t("paperMine")} data-paper-pane="">
			<div className={s.head}>
				<strong>{t("paperMine")}</strong>
				<small>
					{text.length} {t("paperChars")}
				</small>
				{write && text.trim() && <Invite source={{ session, selection }} />}
				<CopyButton aria-label={t("paperCopy")} value={text} disabled={!text} data-paper-copy="" />
			</div>
			<small>{t(write ? "paperPrivate" : "paperReadonly")}</small>
			<TextArea
				className={s.editor}
				value={text}
				aria-label={t("paperMine")}
				data-paper-text=""
				ref={editor}
				data-selectable=""
				rows={14}
				readOnly={!write || action.pending}
				placeholder={t("paperEmpty")}
				onValueChange={(value) => set(value === paper.text ? undefined : { kind: "edit", revision, text: value })}
			/>
			<ErrorLine text={conflict ? t("paperStale") : full ? t("paperFull") : action.error} />
			<div className={s.controls}>
				<output>
					{write && (action.pending || dirty || paper.revision > 0) && t(action.pending ? "paperSaving" : state)}
				</output>
				{write && dirty && (
					<ConfirmPopover
						title={t("paperRevert")}
						text={t(conflict ? "paperStale" : "paperDirty")}
						act={t("paperRevert")}
						onConfirm={async () => set(undefined)}
						trigger={
							<Button density="compact" hierarchy="tertiary" data-paper-revert="" disabled={action.pending}>
								{t(conflict ? "paperReload" : "paperRevert")}
							</Button>
						}
					/>
				)}
				{write && (
					<Button
						hierarchy="primary"
						density="compact"
						data-paper-save=""
						disabled={!canSave}
						onClick={() => void save()}
					>
						{t("paperSave")}
					</Button>
				)}
			</div>
		</section>
	);
}
function PaperView({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(Notebook, { session }, reading);
	if (hold.kind === "loading") return <output className={s.paper}>{t("paperLoading")}</output>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable" || !hold.held.data.access || !hold.held.data.paper)
		return <div className={s.paper}>{t("workUnavailablePaper")}</div>;
	return (
		<Editor
			key={session}
			session={session}
			held={hold.held}
			paper={hold.held.data.paper}
			write={hold.held.data.access.write}
		/>
	);
}
export const paperPart = sidePart({
	token: PaperPane,
	title: messages.message("paperMine"),
	icon: DescriptionIcon,
	opens: "open",
	component: PaperView,
	commands: PaperCommands,
});
