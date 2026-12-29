// 共享普通会话沿用原会话编号，文稿和提醒不进入个人发现或同名讨论群。
import {
	arr,
	bool,
	int,
	listOf,
	method,
	obj,
	oneOf,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	ThingId,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { BotId, mainBot, starters, visibleBot } from "./bots.ts";
import { hooty } from "./plugin.ts";
import { Line, Note, PaperAccess } from "./room.ts";

export const sharedBots = [mainBot, ...starters].map(visibleBot);
export const SharedCard = obj({
	entry: int({ min: 1 }),
	ticket: str(),
	author: PersonId,
	source: str(),
	text: str(),
	bot: BotId,
	mentions: arr(PersonId),
	state: oneOf("ask", "ready", "added", "dismissed"),
});
export type SharedCard = Static<typeof SharedCard>;
export const HandleCard = obj({ entry: int({ min: 1 }), ticket: str(), action: oneOf("adopt", "dismiss", "list") });
export const DraftMember = obj({ person: PersonId, name: str(), write: bool() });
export type DraftMember = Static<typeof DraftMember>;
export const SharedDesk = hooty.remote("shared-desk", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({ person: PersonId, thing: ThingId }),
	state: { cards: listOf(SharedCard), paper: listOf(Line), write: whileFollowed(bool()), send: whileFollowed(bool()) },
	methods: {
		members: method(obj({}), arr(DraftMember)),
		paperAccess: method(PaperAccess),
		review: method(HandleCard),
		note: method(Note),
		more: method(obj({ lane: oneOf("cards", "paper") })),
	},
});
