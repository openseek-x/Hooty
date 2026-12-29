// 主 Bot 展示各个个人 Bot 的入口。在原 Bot 的主聊天处理，采纳目标不由当前页面推断。
import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	ErrorLine,
	OpenInNewIcon,
	useAction,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type Library, LibraryView } from "./bot-editor.tsx";
import { BotFace } from "./bot-face.tsx";
import { FirstOffer, type Offer, usePending } from "./bot-inbox.tsx";
import { useOpen } from "./bot-library.tsx";
import { PaperPane, scope, useEdits } from "./bot-paper.tsx";
import s from "./bot-work.module.css";
import { type Card, draftOf, heading, Notebook } from "./bot-work.ts";
import { type Bot, type BotId, MAIN, visibleBot } from "./bots.ts";
import { messages } from "./messages.ts";
import { ProfileButton, ProfileCards } from "./room-profile.tsx";

const info = ["info"] as const;
function Source({ session }: { session: SessionId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const place = useWorkspace(session, info);
	if (place.kind === "failed") return <ErrorLine text={place.error} />;
	if (place.kind !== "ready" || !place.held.data.info.present) return null;
	const title = place.held.data.info.name;
	return (
		<Button
			type="button"
			density="compact"
			hierarchy="tertiary"
			data-work-source=""
			title={t("workSource")}
			iconEnd={<OpenInNewIcon />}
			onClick={() => links.open({ kind: "workspace", workspace: session })}
		>
			<span className={s.truncate}>{title ? `${t("workOriginal")} ${title}` : t("workSource")}</span>
		</Button>
	);
}

type Target = { session: SessionId; write: boolean };
function SuggestionCard({ card, held, item, target }: { card: Card; held: Offer; item: Bot; target: Target }) {
	const { t, locale } = useMessages(messages);
	const me = useMe();
	const side = useSessionSide();
	const [edit] = useEdits(target.session);
	const action = useAction(held);
	const { suggestion } = card;
	const ready = suggestion.ready;
	const writable = card.write && target.write;
	async function respond(choice: "list" | "adopt" | "dismiss") {
		const result = await action.run((ctx) =>
			held.plain.review(
				{
					action: choice,
					home: target.session,
					locale: locale === "zh-Hans" || locale === "zh-Hant" ? locale : "en",
				},
				ctx,
			),
		);
		if (choice === "adopt" && result.kind === "done") side?.open(PaperPane);
	}
	return (
		<article className={s.card} aria-label={t("workSuggestions")} data-work-card={item.bot}>
			<div className={s.head}>
				<ProfileCards>
					<ProfileButton speaker={visibleBot(item)} />
				</ProfileCards>
				<small className={s.status}>{t(ready ? "workFollow" : "workQuestion")}</small>
				{card.session !== target.session && <Source session={card.session} />}
			</div>
			<div className={s.preview} data-selectable="">
				<p>
					{me?.kind === "person" && <strong>@{me.name} </strong>}
					{t(ready ? heading[suggestion.approach] : "workAsk")}
				</p>
				{ready && <div data-work-preview="">{draftOf(suggestion, t("workTip"))}</div>}
			</div>
			{writable ? (
				<div className={s.controls}>
					<Button
						type="button"
						density="compact"
						hierarchy="primary"
						data-work-action={ready ? "adopt" : "list"}
						disabled={action.pending || (ready && !!edit)}
						onClick={() => void respond(ready ? "adopt" : "list")}
					>
						{t(ready ? "paperAdd" : "workList")}
					</Button>
					<Button
						type="button"
						density="compact"
						hierarchy="tertiary"
						data-work-action="dismiss"
						disabled={action.pending}
						onClick={() => void respond("dismiss")}
					>
						{t("workDismiss")}
					</Button>
					{edit && ready && <small>{t("paperPending")}</small>}
				</div>
			) : (
				<small>{t("paperReadonly")}</small>
			)}
			<ErrorLine text={action.error} />
		</article>
	);
}

function Home({ library, bots, home, target }: { library: Library; bots: Bot[]; home: BotId; target: Target }) {
	const { t } = useMessages(messages);
	const { byBot, error } = usePending();
	const { busy, open, error: opening } = useOpen(library);
	const items = bots.filter((item) => byBot.has(item.bot) && (home === MAIN || item.bot === home));
	if (error) return <ErrorLine text={error} />;
	if (!items.length) return null;
	return (
		<section className={s.home} data-work-home="" aria-label={t("workSuggestions")}>
			{items.map((item) => (
				<FirstOffer key={item.bot} tickets={byBot.get(item.bot)!}>
					{(card, held, ticket) =>
						home === item.bot ? (
							<SuggestionCard key={ticket} card={card} held={held} item={item} target={target} />
						) : (
							<Button
								key={ticket}
								type="button"
								hierarchy="tertiary"
								data-work-open={item.bot}
								title={t("workView")}
								className={s.link}
								disabled={busy}
								iconStart={<BotFace profile={visibleBot(item)} />}
								iconEnd={<ChevronRightIcon />}
								onClick={() => void open({ kind: "home", bot: item.bot })}
							>
								<strong className={s.truncate}>{item.profile.name}</strong>
								<span className={s.truncate}>
									{t(card.suggestion.ready ? heading[card.suggestion.approach] : "workQuestion")} ·{" "}
									{card.suggestion.items[0]}
								</span>
							</Button>
						)
					}
				</FirstOffer>
			))}
			{opening && <ErrorLine text={opening} />}
		</section>
	);
}

export function BotHome({ session }: { session: SessionId }) {
	const hold = useHeld(Notebook, { session }, scope);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const access = hold.kind === "ready" ? hold.held.data.access : undefined;
	const home = access?.home;
	if (!home || !access) return null;
	return (
		<LibraryView>
			{(library, bots) => (
				<Home key={session} library={library} bots={bots} home={home} target={{ session, write: access.write }} />
			)}
		</LibraryView>
	);
}
