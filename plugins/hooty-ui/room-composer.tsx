// 草稿按本人、群和私聊分区隔离。团队群里用 @ 直接点名并保留正文，私聊和个人群保留回答对象选择。
import { Button, IconButton, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ArrowUpwardIcon,
	CheckIcon,
	CloseIcon,
	ErrorLine,
	ForumIcon,
	KeyboardArrowDownIcon,
	LockIcon,
	Menu,
	plugin,
	useAction,
	useMessages,
	usePageSlot,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { BotFace } from "./bot-face.tsx";
import { PAPER_LIMIT } from "./bot-work.ts";
import type { BotId } from "./bots.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import s from "./room.module.css";
import type { Line, RoomInfo } from "./room.ts";
import { RoomAvatar } from "./room-avatar.tsx";
import { addressed, options, pick } from "./room-mentions.ts";
import type { RoomHold } from "./room-panel.tsx";

type Draft = { text: string; request: string; bot?: BotId; quote?: { id: string; text: string } };
const drafts = plugin(hooty.name).pageSlot<Draft | undefined>("room-draft", { initial: undefined });
export function useDraft(session: SessionId, info: RoomInfo, lane: boolean | "paper") {
	return usePageSlot(drafts, JSON.stringify([info.me, session, lane]));
}
export const quoted = (line: Line, previous?: Draft, bot?: BotId): Draft => ({
	...(bot ? { bot } : {}),
	...previous,
	text: previous?.text ?? "",
	request: uuidv7(),
	quote: { id: line.id, text: line.text },
});
type FormProps = { held: RoomHold; session: SessionId; privateChat: boolean };
function ChooseBot({
	info,
	bot,
	disabled,
	choose,
	privateChat,
}: {
	info: RoomInfo;
	bot: BotId | undefined;
	disabled: boolean;
	privateChat: boolean;
	choose: (id?: BotId) => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const current = info.bots.find((b) => b.bot === bot);
	const label = t(info.team ? "roomTalk" : "roomAll");
	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger
				disabled={disabled}
				render={
					<Button
						type="button"
						hierarchy="tertiary"
						data-bot-picker={bot ?? ""}
						iconEnd={<KeyboardArrowDownIcon />}
						iconStart={current ? <BotFace profile={current} /> : <ForumIcon />}
					/>
				}
			>
				<span className={s.clip}>{current?.name ?? (bot ? t("roomRemoved") : label)}</span>
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner side="top" align="start">
					<Menu.Popup>
						{!privateChat && (
							<Menu.Item
								icon={<ForumIcon />}
								endAdornment={!bot ? <CheckIcon /> : undefined}
								onClick={() => choose()}
							>
								{label}
							</Menu.Item>
						)}
						{info.bots.map((item) => (
							<Menu.Item
								key={item.bot}
								data-bot-pick={item.bot}
								icon={<BotFace profile={item} />}
								endAdornment={bot === item.bot ? <CheckIcon /> : undefined}
								onClick={() => choose(item.bot)}
							>
								<span className={s.clip}>{item.name}</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}
export function RoomComposer({ held, session, privateChat }: FormProps) {
	const { info } = held.data;
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [draft, set] = useDraft(session, info, privateChat);
	const ref = useRef<HTMLTextAreaElement>(null);
	const candidates = useRef<HTMLDivElement>(null);
	const pos = useRef<number>(undefined);
	const list = useId();
	const [caret, move] = useState(-1);
	const [index, highlight] = useState(0);
	const text = draft?.text ?? "";
	const teamChat = info.team && !privateChat;
	const choices = caret < 0 ? [] : options(privateChat ? { ...info, team: false } : info, text, caret);
	const selected = teamChat ? undefined : (draft?.bot ?? (privateChat ? info.bots[0]?.bot : undefined));
	const turn = addressed(info, text, selected);
	const busy = action.pending;
	const missing = turn.bot && !info.bots.some((b) => b.bot === turn.bot);
	const ready = info.send && !!turn.text && !busy && !missing;
	const change = (body: string, bot?: BotId, quote?: Draft["quote"]) =>
		set({ request: uuidv7(), text: body, ...(bot ? { bot } : {}), ...(quote ? { quote } : {}) });
	const choose = (bot?: BotId) => {
		// 显式切换时移除原先句首已经解析出的 Bot，保留正文。
		change(turn.text !== text.trim() ? turn.text : text, bot, draft?.quote);
		move(-1);
		ref.current?.focus();
	};
	useLayoutEffect(() => {
		if (!draft || pos.current === undefined) return;
		ref.current?.focus();
		ref.current?.setSelectionRange(pos.current, pos.current);
		pos.current = undefined;
	}, [draft]);
	const accept = (i: number) => {
		const item = choices[i];
		if (!item) return;
		const next = pick(text, caret, item);
		pos.current = next.caret;
		change(next.text, selected, draft?.quote);
		move(-1);
	};
	const triggerMention = () => {
		if (choices.length > 0) {
			move(-1);
			ref.current?.focus();
			return;
		}
		const el = ref.current;
		const start = el?.selectionStart ?? text.length;
		const end = el?.selectionEnd ?? start;
		const before = text.slice(0, start);
		const pad = before.length > 0 && /[\w.+-]$/u.test(before) ? " " : "";
		const nextText = `${before}${pad}@${text.slice(end)}`;
		const nextCaret = before.length + pad.length + 1;
		pos.current = nextCaret;
		change(nextText, selected, draft?.quote);
		move(nextCaret);
		highlight(0);
	};
	async function send() {
		if (!ready || !draft) return;
		move(-1);
		const result = await action.run((ctx) =>
			held.plain.send(
				{
					request: draft.request,
					text,
					privately: privateChat,
					...(selected ? { bot: selected } : {}),
					...(draft.quote ? { quote: draft.quote.id } : {}),
				},
				ctx,
			),
		);
		if (result.kind === "done") set((current) => (current?.request === draft.request ? undefined : current));
	}
	if (!info.send || (privateChat && !info.bots.length))
		return (
			<small className={s.readOnly}>
				<LockIcon />
				{t(info.send ? "roomPrivateNoBots" : "paperReadonly")}
			</small>
		);
	return (
		<form
			className={s.compose}
			onSubmit={(e) => {
				e.preventDefault();
				void send();
			}}
		>
			{draft?.quote && (
				<div className={s.quote}>
					<small className={s.clip} title={draft.quote.text}>
						{t("roomQuote")} · {draft.quote.text}
					</small>
					<IconButton
						type="button"
						aria-label={t("roomClear")}
						disabled={busy}
						onClick={() => change(text, draft.bot)}
					>
						<CloseIcon />
					</IconButton>
				</div>
			)}
			{choices.length > 0 && (
				<div className={s.candidates} ref={candidates} id={list} role="listbox" aria-label={t("roomMembers")}>
					{choices.map((item, i) => (
						<button
							key={item.name}
							type="button"
							role="option"
							data-room-option={item.name}
							id={`${list}-${i}`}
							aria-selected={i === index}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => accept(i)}
						>
							<RoomAvatar speaker={item} />
							<span className={s.clip}>@{item.name}</span>
							<small>{t("bot" in item ? "roomAnswer" : "roomRemind")}</small>
						</button>
					))}
				</div>
			)}
			<TextArea
				ref={ref}
				data-room-input=""
				rows={1}
				aria-label={t("roomMessage")}
				aria-controls={choices.length ? list : undefined}
				aria-activedescendant={choices.length ? `${list}-${index}` : undefined}
				maxLength={PAPER_LIMIT}
				placeholder={t("roomSay")}
				readOnly={busy}
				value={text}
				onValueChange={(body) => {
					change(body, selected, draft?.quote);
					move(ref.current?.selectionStart ?? body.length);
					highlight(0);
				}}
				onSelect={(e) => {
					move(e.currentTarget.selectionStart);
					highlight(0);
				}}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing) return;
					if (choices.length) {
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							move(-1);
							return;
						}
						if (e.key === "ArrowUp" || e.key === "ArrowDown") {
							e.preventDefault();
							const next = (index + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
							highlight(next);
							candidates.current?.children[next]?.scrollIntoView({ block: "nearest" });
							return;
						}
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							accept(index);
							return;
						}
					}
					if (e.key === "Enter" && !e.shiftKey) {
						e.preventDefault();
						void send();
					}
				}}
			/>
			<div className={s.row}>
				{teamChat ? (
					<Tooltip.Root>
						<Tooltip.Trigger
							render={
								<IconButton
									type="button"
									hierarchy="tertiary"
									density="compact"
									className={s.atButton}
									data-room-mention-trigger=""
									aria-label={t("roomMentionTrigger")}
									aria-expanded={choices.length > 0}
									disabled={busy}
									onMouseDown={(e) => e.preventDefault()}
									onClick={triggerMention}
								/>
							}
						>
							<span aria-hidden="true">@</span>
						</Tooltip.Trigger>
						<Tooltip.Portal>
							<Tooltip.Positioner side="top">
								<Tooltip.Popup>{t("roomMentionTrigger")}</Tooltip.Popup>
							</Tooltip.Positioner>
						</Tooltip.Portal>
					</Tooltip.Root>
				) : info.bots.length || turn.bot ? (
					<ChooseBot info={info} bot={turn.bot} privateChat={privateChat} choose={choose} disabled={busy} />
				) : (
					<small>{t("roomTalk")}</small>
				)}
				<IconButton
					data-room-send=""
					density="default"
					type="submit"
					hierarchy={ready ? "primary" : "tertiary"}
					aria-label={t("roomSend")}
					disabled={!ready}
				>
					<ArrowUpwardIcon />
				</IconButton>
			</div>
			<ErrorLine text={missing ? t("roomReselect") : action.error} />
		</form>
	);
}
