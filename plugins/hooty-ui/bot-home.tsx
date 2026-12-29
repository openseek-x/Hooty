// 只有 Hooty 的主聊天展示跟进。默认只占一行，按需展开来源、预览和处理操作。
import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	OpenInNewIcon,
	useAction,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { FirstOffer, type Offer, usePending } from "./bot-inbox.tsx";
import { PaperPane, scope, useEdits } from "./bot-paper.tsx";
import s from "./bot-work.module.css";
import { type Card, draftOf, heading, Notebook } from "./bot-work.ts";
import { MAIN, mainBot, visibleBot } from "./bots.ts";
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
function SuggestionCard({ card, held, target }: { card: Card; held: Offer; target: Target }) {
	const { t, locale } = useMessages(messages);
	const me = useMe();
	const side = useSessionSide();
	const [edit] = useEdits(target.session);
	const action = useAction(held);
	const [expanded, setExpanded] = useState(false);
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
		<article className={s.card} aria-label={t("workSuggestions")} data-work-card={MAIN}>
			<div className={s.head}>
				<ProfileCards>
					<ProfileButton speaker={visibleBot(mainBot)} />
				</ProfileCards>
				<Button
					type="button"
					density="compact"
					hierarchy="tertiary"
					className={s.link}
					data-work-toggle=""
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
					iconEnd={expanded ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
				>
					<strong>{t(ready ? heading[suggestion.approach] : "workQuestion")}</strong>
					<span className={s.truncate}>
						{expanded ? me?.kind === "person" && `@${me.name}` : suggestion.items[0]}
					</span>
				</Button>
			</div>
			{expanded && (
				<>
					{card.session !== target.session && <Source session={card.session} />}
					<div className={s.preview} data-selectable="">
						{!ready && <p>{t("workAsk")}</p>}
						{ready && <div data-work-preview="">{draftOf(suggestion)}</div>}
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
				</>
			)}
			<ErrorLine text={action.error} />
		</article>
	);
}

function Home({ target }: { target: Target }) {
	const { t } = useMessages(messages);
	const { byBot, error } = usePending();
	if (error) return <ErrorLine text={error} />;
	const tickets = byBot.get(MAIN);
	if (!tickets) return null;
	return (
		<section className={s.home} data-work-home="" aria-label={t("workSuggestions")}>
			<FirstOffer tickets={tickets}>
				{(card, held, ticket) => <SuggestionCard key={ticket} card={card} held={held} target={target} />}
			</FirstOffer>
		</section>
	);
}

export function BotHome({ session }: { session: SessionId }) {
	const hold = useHeld(Notebook, { session }, scope);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const access = hold.kind === "ready" ? hold.held.data.access : undefined;
	if (access?.home !== MAIN) return null;
	return <Home key={session} target={{ session, write: access.write }} />;
}
