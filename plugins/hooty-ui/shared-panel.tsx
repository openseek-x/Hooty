// 原会话整页复用同一份建议列表，按不可变条目定位，身份切换时不带走草稿。
import { Button, TextArea } from "@earendil-works/elanor-react";
import { type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type Held,
	useAction,
	useHeld,
	useMe,
	useMessages,
	usePageSlot,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import modal from "./bot.module.css";
import { Dialog } from "./bot-editor.tsx";
import { jointEdits } from "./bot-paper.tsx";
import s from "./bot-work.module.css";
import { hasSignal, PAPER_LIMIT } from "./bot-work.ts";
import { SessionBot } from "./bots.ts";
import { composite } from "./dispatch.ts";
import { DispatchCard } from "./dispatch-card.tsx";
import { messages } from "./messages.ts";
import { type DraftMember, type SharedCard, SharedDesk, sharedBots } from "./shared-work.ts";

const suggestions = ["cards", "write", "send"] as const;
const fields = ["cards", "write", "send", "paper"] as const;
const audience = ["shared"] as const;
type Desk = Held<typeof SharedDesk, typeof suggestions>;
function Suggestion({ held, card }: { held: Desk; card: SharedCard }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { entry, ticket, state } = card;
	const apply = (choice: "list" | "adopt" | "dismiss") =>
		void action.run((ctx) => held.plain.review({ entry, ticket, action: choice }, ctx));
	if (state === "dismissed" || state === "added") return null;
	return (
		<article className={s.card} aria-label={t("workFollow")} data-shared-offer={entry}>
			<div className={s.head}>
				<strong>{sharedBots.find((b) => b.bot === card.bot)?.name}</strong>
				<small>{t("workFollow")}</small>
			</div>
			<div className={s.preview} data-selectable="">
				{card.text}
			</div>
			{state === "ask" && <small>{t("workAsk")}</small>}
			{held.data.send && (
				<div className={s.controls}>
					<Button
						type="button"
						density="compact"
						data-shared-adopt=""
						disabled={action.pending || (state === "ready" && !held.data.write)}
						onClick={() => apply(state === "ask" ? "list" : "adopt")}
					>
						{t(state === "ask" ? "workList" : "roomAdd")}
					</Button>
					<Button
						type="button"
						density="compact"
						hierarchy="tertiary"
						disabled={action.pending}
						onClick={() => apply("dismiss")}
					>
						{t("workDismiss")}
					</Button>
				</div>
			)}
			<ErrorLine text={action.error} />
		</article>
	);
}
export function TurnWork({ session, entry, text }: { session: SessionId; entry: number; text: string }) {
	const signal = hasSignal(text);
	const scope = useHeld(SessionBot, signal || composite(text) ? { session } : undefined, audience);
	const shared = scope.kind === "ready" && scope.held.data.shared;
	const desk = useHeld(SharedDesk, shared && signal ? { session } : undefined, suggestions);
	const card = desk.kind === "ready" ? desk.held.data.cards.rows.find((c) => c.entry === entry) : undefined;
	return (
		<>
			<DispatchCard session={session} id={`${shared ? "s" : "p"}${entry}`} text={text} />
			{card && desk.kind === "ready" && (
				<div className={s.shared}>
					<Suggestion key={card.ticket} held={desk.held} card={card} />
				</div>
			)}
		</>
	);
}

export function SharedLink({ session }: { session: SessionId }) {
	const { t } = useMessages(messages);
	const me = useMe();
	const [draft, set] = usePageSlot(jointEdits, me?.kind === "person" ? `${me.person}:${session}` : undefined);
	const show = (open: boolean) =>
		set((current) => (current ? { ...current, open } : { open, text: "", request: uuidv7() }));
	const desk = useHeld(SharedDesk, { session }, fields);
	const held = desk.kind === "ready" ? desk.held : undefined;
	const action = useAction(held);
	if (desk.kind === "failed") return <ErrorLine text={desk.error} />;
	if (!held) return null;
	const { paper, write, cards } = held.data;
	const pending = cards.rows.filter((c) => c.state === "ask" || c.state === "ready");
	const save = async () => {
		if (!write || action.pending || !draft?.text.trim() || draft.text.length > PAPER_LIMIT) return;
		const { text, request } = draft;
		const result = await action.run((ctx) => held.plain.note({ text, request }, ctx));
		if (result.kind === "done")
			set((current) =>
				current?.request === request ? { open: current.open, text: "", request: uuidv7() } : current,
			);
	};
	const more = (lane: "cards" | "paper") => (
		<Button
			type="button"
			disabled={action.pending}
			onClick={() => void action.run((ctx) => held.plain.more({ lane }, ctx))}
		>
			{t("roomMore")}
		</Button>
	);
	return (
		<>
			<Button type="button" data-shared-draft="" hierarchy="tertiary" density="compact" onClick={() => show(true)}>
				{t("roomJoint")}
				{pending.length > 0 && ` · ${pending.length}`}
			</Button>
			{draft?.open && (
				<Dialog title={t("roomJoint")} close={() => show(false)}>
					<div className={modal.fields}>
						<Access held={held} session={session} />
						{pending.map((card) => (
							<section key={card.ticket} className={s.shared}>
								<small className={s.truncate} title={card.source}>
									{t("workSource")} · {card.source}
								</small>
								<Suggestion held={held} card={card} />
							</section>
						))}
						{cards.moreAfter && more("cards")}
						{paper.moreAfter && more("paper")}
						{!paper.rows.length && <small>{t("paperEmpty")}</small>}
						{[...paper.rows].reverse().map((row) => (
							<div key={row.id} className={s.preview} data-shared-note="">
								<small>{row.author.name}</small>
								<p>{row.text}</p>
							</div>
						))}
						{write ? (
							<>
								<TextArea
									rows={3}
									maxLength={PAPER_LIMIT}
									aria-label={t("roomNote")}
									placeholder={t("roomNote")}
									data-shared-input=""
									value={draft.text}
									disabled={action.pending}
									onValueChange={(text) => set({ open: true, text, request: uuidv7() })}
								/>
								<Button
									type="button"
									data-shared-save=""
									disabled={action.pending || !draft.text.trim() || draft.text.length > PAPER_LIMIT}
									onClick={() => void save()}
								>
									{t("roomAppend")}
								</Button>
							</>
						) : (
							<small>{t("roomReadOnly")}</small>
						)}
						<ErrorLine text={action.error} />
					</div>
				</Dialog>
			)}
		</>
	);
}

function Access({ held, session }: { held: Desk; session: SessionId }) {
	const place = useWorkspace(session, []);
	const { t } = useMessages(messages);
	const [people, set] = useState<DraftMember[]>();
	const action = useAction(held);
	if (place.kind !== "ready" || !place.held.can.share) return null;
	const change = async (member?: DraftMember) => {
		if (action.pending) return;
		const result = await action.run(async (ctx) => {
			if (member) await held.plain.paperAccess({ person: member.person, write: !member.write }, ctx);
			return held.plain.members({}, ctx);
		});
		if (result.kind === "done") set(result.value);
	};
	return (
		<>
			<Button
				type="button"
				density="compact"
				hierarchy="tertiary"
				data-shared-access=""
				aria-expanded={!!people}
				disabled={action.pending}
				onClick={() => (people ? set(undefined) : void change())}
			>
				{t("roomPaperAccess")}
			</Button>
			{people && <small>{t("roomDraftHint")}</small>}
			{people?.map((p) => (
				<div className={modal.line} key={p.person}>
					<span className={modal.info}>
						<b title={p.name}>{p.name}</b>
					</span>
					<Button
						type="button"
						hierarchy="tertiary"
						density="compact"
						aria-label={`${t("roomCanWrite")} ${p.name}`}
						data-shared-member={p.person}
						aria-pressed={p.write}
						disabled={action.pending}
						onClick={() => void change(p)}
					>
						{t(p.write ? "roomCanWrite" : "roomReadOnly")}
					</Button>
				</div>
			))}
			<ErrorLine text={action.error} />
		</>
	);
}
