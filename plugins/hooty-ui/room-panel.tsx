// 只在已建讨论群的会话中接管聊天区域。分支、文稿、发布确认都固定到同一个会话对象。
import { imageLinks, Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, CopyButton, IconButton, TextArea } from "@earendil-works/elanor-react";
import { type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	CallSplitIcon,
	CheckIcon,
	ChevronRightIcon,
	DescriptionIcon,
	ErrorLine,
	GroupIcon,
	type Held,
	LockIcon,
	SmartToyIcon,
	UndoIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import modal from "./bot.module.css";
import { Dialog } from "./bot-editor.tsx";
import { BotHome } from "./bot-home.tsx";
import { Invite } from "./bot-library.tsx";
import { heading, PAPER_LIMIT } from "./bot-work.ts";
import { SessionBot } from "./bots.ts";
import { DispatchCard } from "./dispatch-card.tsx";
import { messages } from "./messages.ts";
import s from "./room.module.css";
import { Discussion, type Line, type Participant, type RoomInfo, roomParts } from "./room.ts";
import { RoomAvatar } from "./room-avatar.tsx";
import { quoted, RoomComposer, useDraft } from "./room-composer.tsx";
import { type Management, ManageRoom } from "./room-management.tsx";
import { mentioned, sameAudience } from "./room-mentions.ts";
import { ProfileButton, ProfileCards } from "./room-profile.tsx";

const status = ["discussion"] as const;
const fields = ["info", "thread", "branch", "paper"] as const;
export type RoomHold = Held<typeof Discussion, typeof fields>;
export function SessionContent({ session }: { session: SessionId }) {
	const { t } = useMessages(messages);
	const scope = useHeld(SessionBot, { session }, status);
	const joined = scope.kind === "ready" && scope.held.data.discussion === "joined";
	const room = useHeld(Discussion, joined ? { session } : undefined, fields);
	if (scope.kind !== "ready" || scope.held.data.discussion === "none") return <BotHome session={session} />;
	return (
		<section className={s.room} data-room-root={session}>
			{!joined ? (
				<output>{t("roomNoAccess")}</output>
			) : room.kind === "loading" ? (
				<output>{t("roomLoading")}</output>
			) : room.kind === "ready" ? (
				<Room key={session} held={room.held} session={session} />
			) : (
				<ErrorLine text={room.kind === "failed" ? room.error : room.why} />
			)}
		</section>
	);
}
type ReturnPreview = { line: Line; audience: Participant[] };
function BringBack({
	held,
	preview,
	close,
	done,
}: {
	held: RoomHold;
	preview: ReturnPreview;
	close: () => void;
	done: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { info } = held.data;
	const { line, audience } = preview;
	const { name, code } = roomParts(info.title);
	const [text, edit] = useState(line.text);
	const names = mentioned(info, text);
	const stale =
		audience.length !== info.people.length ||
		audience.some((p, i) => p.person !== info.people[i]?.person || p.name !== info.people[i]?.name);
	const valid = info.send && text.trim() && names && !stale && !action.pending;
	async function send() {
		if (!valid) return;
		const result = await action.run((ctx) => held.plain.publish({ source: line.id, text, audience }, ctx));
		if (result.kind === "done") done();
	}
	return (
		<Dialog title={t("roomPublish")} close={close}>
			<form
				className={modal.fields}
				onSubmit={(e) => {
					e.preventDefault();
					void send();
				}}
			>
				<div className={s.destination}>
					<div className={s.identity}>
						<GroupIcon />
						<strong className={s.wrap}>{name}</strong>
						<small className={s.code}>{code}</small>
					</div>
					<small className={s.wrap}>
						{t("roomAudience")} · {audience.map((p) => p.name).join("、")}
					</small>
				</div>
				<TextArea
					rows={6}
					maxLength={PAPER_LIMIT}
					aria-label={t("roomMessage")}
					value={text}
					onValueChange={edit}
					data-room-return-text=""
					readOnly={action.pending}
				/>
				{names && names.length > 0 && (
					<small>
						{t("roomNotify")} · {names.map((p) => `@${p.name}`).join(" ")}
					</small>
				)}
				<ErrorLine text={stale ? t("roomStale") : !names ? t("roomUnknown") : action.error} />
				<div className={modal.footer}>
					<Button type="button" hierarchy="tertiary" onClick={close} disabled={action.pending}>
						{t("botCancel")}
					</Button>
					<Button type="submit" hierarchy="primary" data-room-confirm="" disabled={!valid}>
						{t("roomConfirm")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
function MessageTools({ text, branch, recall }: { text: string; branch?: () => void; recall?: () => void }) {
	const { t } = useMessages(messages);
	return (
		<div className={s.tools}>
			{branch && (
				<IconButton
					type="button"
					aria-label={t("roomPrivate")}
					title={t("roomPrivate")}
					data-room-private=""
					onClick={branch}
				>
					<CallSplitIcon />
				</IconButton>
			)}
			<CopyButton value={text} aria-label={t("roomCopy")} title={t("roomCopy")} data-room-copy="" />
			{recall && (
				<IconButton
					type="button"
					aria-label={t("roomRecall")}
					title={t("roomRecall")}
					data-room-recall=""
					onClick={recall}
				>
					<UndoIcon />
				</IconButton>
			)}
		</div>
	);
}

function Entry({
	session,
	line,
	held,
	privateChat,
	branch,
	recall,
	publish,
}: {
	line: Line;
	session: SessionId;
	held: RoomHold;
	privateChat: boolean;
	branch: () => void;
	recall: () => void;
	publish: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { info } = held.data;
	const offer = line.kind === "offer";
	const fromBot = offer || line.kind === "reply";
	const bot = fromBot ? info.bots.find((b) => b.bot === line.bot) : undefined;
	const speaker = fromBot ? bot : info.people.find((p) => p.person === line.author.person);
	const target = line.kind === "post" && line.target && info.bots.find((b) => b.bot === line.target);
	const own = !fromBot && line.author.person === info.me;
	const canBranch =
		info.send && info.team && !privateChat && (info.bots.length > 0 || held.data.branch.rows.length > 0);
	const disabled = action.pending || !info.send;
	const decide = (choice: "list" | "adopt" | "dismiss") =>
		void action.run((ctx) => held.plain.decide({ source: line.id, action: choice }, ctx));
	const quote = line.kind === "post" ? line.quote : undefined;
	const origin = offer || line.kind === "reply" ? held.data.thread.rows.find((r) => r.id === line.source) : undefined;
	const source = offer ? origin : undefined;
	const changed = (fromBot && !bot) || (offer ? !sameAudience(info, line) : !!origin && !sameAudience(info, origin));
	if (offer && line.state === "dismissed") return null;
	return (
		<article className={s.entry} data-room-entry={line.kind} data-own={own} data-card={offer}>
			<div className={s.byline}>
				{speaker ? (
					<ProfileButton className={s.author} speaker={speaker} room={info} />
				) : (
					<span className={`${s.author} ${s.former}`}>
						{fromBot ? <SmartToyIcon /> : <RoomAvatar speaker={line.author} />}
						<strong className={s.clip}>{fromBot ? t("roomRemoved") : line.author.name}</strong>
					</span>
				)}
				{line.kind === "excerpt" && <small>{t("roomExcerpt")}</small>}
				{line.kind === "return" && <small>{t("roomReturned")}</small>}
				{line.kind === "post" && line.target && (
					<small className={s.clip} data-room-target="">
						{target ? (
							<ProfileButton speaker={target} room={info}>
								@{target.name}
							</ProfileButton>
						) : (
							`@${t("roomRemoved")}`
						)}
					</small>
				)}
				{offer && (
					<small className={s.status}>
						{t("workFollow")} · {t(heading[line.approach])}
					</small>
				)}
				{line.kind === "post" && line.structured && line.mentions.length > 0 && (
					<small data-room-targets="" className={s.clip}>
						{line.mentions.map((id) => {
							const person = info.people.find((p) => p.person === id);
							return person ? (
								<ProfileButton key={id} speaker={person} room={info}>
									@{person.name}
								</ProfileButton>
							) : (
								<span key={id}>@{t("roomMissingMember")}</span>
							);
						})}
					</small>
				)}
				{!own && line.mentions.includes(info.me) && !source?.mentions.includes(info.me) && (
					<small data-room-mention="">{t("roomMentioned")}</small>
				)}
				{!offer && line.text && (
					<MessageTools
						text={line.text}
						branch={canBranch ? branch : undefined}
						recall={own && !privateChat && line.kind === "post" && info.send ? recall : undefined}
					/>
				)}
			</div>
			{source && (
				<details className={s.origin}>
					<summary>
						<ChevronRightIcon />
						{t("roomOriginal")}
						<span className={s.clip}>· {source.text}</span>
					</summary>
					<blockquote data-selectable="">{source.text}</blockquote>
				</details>
			)}
			{quote && <blockquote>{quote}</blockquote>}
			{line.kind === "reply" && !line.text ? (
				<output>
					{t(
						line.state === "stopped" ? "dispatchStopped" : line.state === "failed" ? "roomFailed" : "roomWorking",
					)}
				</output>
			) : line.kind === "reply" ? (
				<div className={s.answer} data-room-answer="" data-selectable="">
					<Markdown text={line.text} components={imageLinks} breaks />
				</div>
			) : (
				<div className={s.body} data-selectable="">
					{line.text}
				</div>
			)}
			{!privateChat && line.kind === "post" && <DispatchCard session={session} id={line.id} text={line.text} />}
			{offer && line.state === "ask" && <span>{t("workAsk")}</span>}
			<div className={s.actions}>
				{(offer || line.kind === "reply") && line.state === "added" && (
					<small className={s.added}>
						<CheckIcon />
						{t("roomAdded")}
					</small>
				)}
				{changed && (offer || line.kind === "reply") && line.state !== "added" && <small>{t("roomStale")}</small>}
				{!changed &&
					!privateChat &&
					((offer && line.state === "ready") || (line.kind === "reply" && line.state === "done")) &&
					info.write && (
						<Button
							type="button"
							hierarchy={offer ? "secondary" : "tertiary"}
							data-room-adopt=""
							iconStart={<DescriptionIcon />}
							disabled={disabled}
							onClick={() => decide("adopt")}
						>
							{t("roomAdd")}
						</Button>
					)}
				{!changed && offer && line.state !== "added" && info.send && (
					<>
						{line.state === "ask" && (
							<Button type="button" hierarchy="secondary" disabled={disabled} onClick={() => decide("list")}>
								{t("workList")}
							</Button>
						)}
						<Button
							type="button"
							hierarchy="tertiary"
							data-room-dismiss=""
							disabled={disabled}
							onClick={() => decide("dismiss")}
						>
							{t("workDismiss")}
						</Button>
					</>
				)}
				{privateChat &&
					own &&
					line.kind === "post" &&
					(line.returned ? (
						<small>{t("roomReturned")}</small>
					) : (
						info.send && (
							<Button
								type="button"
								hierarchy="secondary"
								iconStart={<GroupIcon />}
								data-room-return=""
								onClick={publish}
							>
								{t("roomPublish")}
							</Button>
						)
					))}
			</div>
			<ErrorLine text={action.error} />
		</article>
	);
}
type Lane = "thread" | "branch" | "paper";
function More({ held, lane }: { held: RoomHold; lane: Lane }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	if (!held.data[lane].moreAfter) return null;
	return (
		<>
			<Button
				hierarchy="tertiary"
				density="compact"
				type="button"
				disabled={action.pending}
				onClick={() => void action.run((ctx) => held.plain.more({ lane }, ctx))}
			>
				{t("roomMore")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
function Paper({ session, held, close }: { session: SessionId; held: RoomHold; close: () => void }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { info, paper } = held.data;
	const { name, code } = roomParts(info.title);
	const [value, edit] = useDraft(session, info, "paper");
	const notes = [...paper.rows].reverse();
	const submit = async () => {
		if (!value?.text.trim() || !info.write || action.pending) return;
		const result = await action.run((ctx) => held.plain.note(value, ctx));
		if (result.kind === "done") edit((current) => (current?.request === value.request ? undefined : current));
	};
	return (
		<Dialog title={t(info.team ? "roomJoint" : "roomPaper")} close={close}>
			<form
				className={modal.fields}
				onSubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
			>
				<div className={modal.head}>
					<span className={s.identity} title={info.title}>
						<small className={s.clip}>{name}</small>
						<small className={s.code} data-room-code="">
							{code}
						</small>
					</span>
					<CopyButton
						aria-label={t("paperCopy")}
						disabled={!notes.length || paper.moreAfter}
						value={notes.map((r) => r.text).join("\n\n")}
					/>
				</div>
				<More held={held} lane="paper" />
				{!notes.length && <small>{t("paperEmpty")}</small>}
				{notes.map((note) => {
					const author = info.people.find((p) => p.person === note.author.person);
					return (
						<div className={s.note} key={note.id} data-room-note="">
							<small>{author ? <ProfileButton speaker={author} room={info} /> : note.author.name}</small>
							<div className={s.body} data-selectable="">
								{note.text}
							</div>
						</div>
					);
				})}
				{!info.write && <small>{t("roomReadOnly")}</small>}
				{info.write && (
					<>
						<TextArea
							rows={4}
							data-room-append=""
							maxLength={PAPER_LIMIT}
							value={value?.text ?? ""}
							readOnly={action.pending}
							onValueChange={(text) => edit({ text, request: uuidv7() })}
							placeholder={t("roomNote")}
							aria-label={t("roomAppend")}
						/>
						<Button
							type="submit"
							hierarchy="primary"
							data-room-note-save=""
							disabled={!value?.text.trim() || action.pending}
						>
							{t("roomAppend")}
						</Button>
					</>
				)}
				<ErrorLine text={action.error} />
			</form>
		</Dialog>
	);
}
function RoomHeader({
	info,
	session,
	privateChat,
	back,
	manage,
}: {
	info: RoomInfo;
	session: SessionId;
	privateChat: boolean;
	back: () => void;
	manage: (kind: "bots" | "paper") => void;
}) {
	const { t } = useMessages(messages);
	const scope = t(privateChat ? "roomOnlyMe" : info.team ? "roomTeam" : "roomPersonal");
	return (
		<section
			className={s.header}
			data-bot-room={session}
			data-bot-active={info.bots[0]?.bot}
			data-private={privateChat}
			aria-label={`${scope} · ${info.title}`}
		>
			{privateChat ? (
				<>
					<span className={s.identity}>
						<LockIcon />
						{scope}
					</span>
					<Button hierarchy="tertiary" iconStart={<ArrowBackIcon />} data-room-back="" onClick={back}>
						{t("roomBack")}
					</Button>
				</>
			) : (
				<>
					<div className={s.members} data-room-people="">
						{info.people.map((p) => (
							<ProfileButton key={p.person} speaker={p} room={info}>
								<RoomAvatar speaker={p} />
								<span className={s.clip}>{p.name}</span>
							</ProfileButton>
						))}
					</div>
					<div className={s.controls}>
						{info.team ? (
							<Button
								type="button"
								hierarchy="tertiary"
								data-room-bots=""
								iconStart={<SmartToyIcon />}
								onClick={() => manage("bots")}
							>
								{t("roomBots")} <span className={s.count}>{info.bots.length}</span>
							</Button>
						) : (
							<Invite source={{ session, bots: info.bots }} />
						)}
						<Button
							type="button"
							hierarchy="tertiary"
							data-room-paper=""
							iconStart={<DescriptionIcon />}
							onClick={() => manage("paper")}
						>
							{t(info.team ? "roomJoint" : "roomPaper")}
						</Button>
					</div>
				</>
			)}
		</section>
	);
}
type Overlay = Management | { kind: "paper" } | { kind: "publish"; preview: ReturnPreview } | { kind: "closed" };
function Room({ held, session }: { held: RoomHold; session: SessionId }) {
	const { t } = useMessages(messages);
	const { info, branch, thread } = held.data;
	const [privateChat, enter] = useState(false);
	const [dialog, show] = useState<Overlay>({ kind: "closed" });
	const [, draft] = useDraft(session, info, true);
	const close = () => show({ kind: "closed" });
	const rows = privateChat ? branch.rows : thread.rows;
	const latest = rows[0];
	const area = useRef<HTMLDivElement>(null);
	// 只有消息区的控件需要让开上下两栏。引用和多行草稿会改变输入框高度。
	useLayoutEffect(() => {
		const viewport = area.current!;
		const header = viewport.firstElementChild!;
		const footer = viewport.lastElementChild!;
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const inset = entry.target === header ? "--room-head" : "--room-foot";
				viewport.style.setProperty(inset, `${entry.borderBoxSize[0].blockSize}px`);
			}
		});
		observer.observe(header, { box: "border-box" });
		observer.observe(footer, { box: "border-box" });
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		if (!latest) return;
		const el = area.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [latest]);
	return (
		<ProfileCards>
			<div ref={area} className={s.viewport} data-room-lane={privateChat ? "private" : "group"}>
				<RoomHeader
					info={info}
					session={session}
					privateChat={privateChat}
					back={() => enter(false)}
					manage={(kind) => show({ kind })}
				/>
				<div className={s.feed}>
					<More held={held} lane={privateChat ? "branch" : "thread"} />
					{!rows.length && privateChat && (
						<div className={s.empty}>
							<span className={s.privateMark}>
								<LockIcon />
							</span>
							<strong>{t("roomPrivate")}</strong>
							<small>{t("roomPrivateHint")}</small>
						</div>
					)}
					{!rows.length && !privateChat && (
						<div className={s.empty}>
							<strong className={s.wrap}>{roomParts(info.title).name}</strong>
							<div className={s.faces}>
								{info.bots.map((bot) => (
									<ProfileButton key={bot.bot} speaker={bot} room={info} />
								))}
							</div>
							<small>{t(!info.bots.length ? "roomNoBots" : info.team ? "roomTeamHint" : "roomSoloHint")}</small>
						</div>
					)}
					{[...rows].reverse().map((line) => (
						<Entry
							session={session}
							key={line.id}
							line={line}
							held={held}
							privateChat={privateChat}
							branch={() => {
								draft((current) => quoted(line, current, info.bots[0]?.bot));
								enter(true);
							}}
							recall={() => show({ kind: "recall", source: line.id })}
							publish={() => show({ kind: "publish", preview: { line, audience: info.people } })}
						/>
					))}
				</div>
				<div className={s.footer}>
					<RoomComposer key={String(privateChat)} held={held} session={session} privateChat={privateChat} />
				</div>
			</div>
			{(dialog.kind === "member" ||
				dialog.kind === "bots" ||
				dialog.kind === "remove" ||
				dialog.kind === "recall") && (
				<ManageRoom session={session} held={held} view={dialog} show={show} close={close} />
			)}
			{dialog.kind === "paper" && <Paper session={session} held={held} close={close} />}
			{dialog.kind === "publish" && (
				<BringBack
					held={held}
					preview={dialog.preview}
					close={close}
					done={() => {
						close();
						enter(false);
					}}
				/>
			)}
		</ProfileCards>
	);
}
