// 目录、设置和主聊天共用同一份待处理列表。只订阅有建议的 Bot 的第一条可见卡片。
import { ErrorLine, type Held, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useMemo } from "react";
import s from "./bot-work.module.css";
import { type Card, Discover, Discoveries, heading, type Ticket } from "./bot-work.ts";
import type { BotId } from "./bots.ts";
import { messages } from "./messages.ts";

const entries = ["pending"] as const;
const detail = ["card"] as const;
export type Offer = Held<typeof Discover, typeof detail>;
export function usePending() {
	const hold = useHeld(Discoveries, {}, entries);
	const pending = hold.kind === "ready" ? hold.held.data.pending.rows : undefined;
	const byBot = useMemo(() => {
		const groups = new Map<BotId, Ticket[]>();
		for (const { bot, ticket } of pending ?? []) {
			const group = groups.get(bot);
			if (group) group.push(ticket);
			else groups.set(bot, [ticket]);
		}
		return groups;
	}, [pending]);
	return { byBot, error: hold.kind === "failed" ? hold.error : hold.kind === "unavailable" ? hold.why : undefined };
}
type Props = { tickets: Ticket[]; children: (card: Card, held: Offer, ticket: Ticket) => ReactNode };
export function FirstOffer({ tickets, children, index = 0 }: Props & { index?: number }) {
	const ticket = tickets[index]!;
	const hold = useHeld(Discover, { ticket }, detail);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "ready" && hold.held.data.card) return children(hold.held.data.card, hold.held, ticket);
	if (index + 1 < tickets.length)
		return (
			<FirstOffer tickets={tickets} index={index + 1}>
				{children}
			</FirstOffer>
		);
	return null;
}
export function Badge({ tickets, bot }: { tickets: Ticket[]; bot: BotId }) {
	const { t } = useMessages(messages);
	return (
		<FirstOffer tickets={tickets}>
			{({ suggestion }) => (
				<small className={s.badge} data-bot-pending={bot}>
					{t(suggestion.ready ? heading[suggestion.approach] : "workQuestion")}
				</small>
			)}
		</FirstOffer>
	);
}
