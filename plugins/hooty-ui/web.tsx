// Hooty 的界面。只用上游公开的替换点；够不着的地方用样式，靠 data 标记定位。

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, homePath, useLinkHref, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TitleBarView, type TitleBarViewProps } from "@earendil-works/pi-roam/v1/web/chrome";
import { CodingRailSections, RailFootView, SessionHere, SessionRowMark } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AnswerFoot,
	ComposerFooterView,
	type ComposerFooterViewProps,
	composerPart,
	MessageFoot,
	SessionParts,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Fragment, useEffect, useLayoutEffect } from "react";
import { approvals } from "./approval.tsx";
import { BotRail } from "./bot-library.tsx";
import { paperPart } from "./bot-paper.tsx";
import { BotPicker } from "./bot-picker.tsx";
import chat from "./chat.module.css";
import { StartHint } from "./hint.tsx";
import { Mark, Working } from "./marks.tsx";
import { AnswerActions, SentActions } from "./message-actions.tsx";
import { messages } from "./messages.ts";
import { registerMobile } from "./mobile.tsx";
import { ModePicker } from "./mode-picker.tsx";
import { Notifier, NotifyNudge } from "./notify.tsx";
import { ROOM_INFO_ITEM, ROOM_PAPER_ITEM, SessionContent } from "./room-panel.tsx";
import "./pages.module.css";
import { hooty } from "./plugin.ts";
import { preferenceRows } from "./preferences.tsx";
import { publishCards } from "./publish-card.tsx";
import { RailFoot, RailHead } from "./rail.tsx";
import { registerSchedules, SchedulesEntry } from "./schedule.tsx";
import { searchCards } from "./search-cards.ts";
import { settingsSections } from "./settings.tsx";
import { SessionShare, SHARE_ITEM, useRegisterTitleBar } from "./share.tsx";
import shell from "./shell.module.css";
import "./theme.module.css";
import { AskingReader, RowMark } from "./waiting.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(Components, [
		componentOf(MessageFoot, SentActions),
		componentOf(AnswerFoot, AnswerActions, { replaces: true }),
		componentOf(TitleBarView, TitleBar, { replaces: true }),
		componentOf(RailFootView, RailFoot, { replaces: true }),
		componentOf(SessionRowMark, RowMark, { replaces: true }),
		componentOf(
			SessionHere,
			(props) => (
				<>
					<SessionContent session={props.session} />
					<SessionShare {...props} />
				</>
			),
			{ replaces: true },
		),
		componentOf(ComposerFooterView, ComposerFooter, { replaces: true }),
		componentOf(WorkingMark, Working, { replaces: true }),
		componentOf(SessionMark, Mark, { replaces: true }),
	]);
	self.contribute(SessionParts, [paperPart]);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: hooty.id("bots"), order: 20, component: BotRail },
		{ slot: "header", part: hooty.id("rail-head"), order: 0, component: RailHead },
		// “新会话”下面、搜索上面。
		{ slot: "header", part: hooty.id("schedules"), order: 1, component: SchedulesEntry },
	]);
	registerMobile(self);
	registerSchedules(self);
	settingsSections(self);
	preferenceRows(self);
	approvals(self);
	searchCards(self);
	publishCards(self);
	composerPart(self, { slot: "footer", part: hooty.id("mode"), component: ModePicker });
	composerPart(self, { slot: "below", part: hooty.id("bot-picker"), component: BotPicker });
	composerPart(self, { slot: "below", part: hooty.id("start-hint"), component: StartHint });
	composerPart(self, { slot: "below", part: hooty.id("notify-nudge"), component: NotifyNudge });
});

/** 顶栏：标志换成猫头鹰；手机上把群聊入口和“共享”一起放到右边，不和打开侧边栏的按钮挤在一起。 */
const PHONE_END_ITEMS = [ROOM_INFO_ITEM, ROOM_PAPER_ITEM, SHARE_ITEM] as const;

function TitleBar(props: TitleBarViewProps) {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const { BuiltIn, form, items } = props;
	useRegisterTitleBar();
	useWords();
	useEffect(trackSessionScroll, []);
	const home =
		props.home === null ? null : (
			<a className={shell.home} data-title-bar-home="" href={href(homePath([]))}>
				<span className={shell.homeLabel}>{t("home")}</span>
			</a>
		);
	const right =
		form === "phone"
			? PHONE_END_ITEMS.map((id) => items.find((item) => item.id === id)).filter(
					(item): item is NonNullable<typeof item> => item !== undefined,
				)
			: [];
	const moved = new Set(right);
	const bar =
		right.length === 0 ? (
			<BuiltIn {...props} home={home} />
		) : (
			<BuiltIn
				{...props}
				connection={
					<>
						{props.connection}
						{right.map((item) => (
							<Fragment key={item.id}>{item.node}</Fragment>
						))}
					</>
				}
				home={home}
				items={items.filter((item) => !moved.has(item))}
			/>
		);
	return (
		<>
			{bar}
			<AskingReader />
			<Notifier />
		</>
	);
}

/** 对话滚动自己的列表，文档滚动外层面板。分别计时，滚动时不用重绘整个会话。 */
function trackSessionScroll() {
	const timers = new Map<HTMLElement, number>();
	const hide = (element: HTMLElement) => {
		element.removeAttribute("data-hooty-scrolling");
		timers.delete(element);
	};
	const scroll = ({ target }: Event) => {
		if (!(target instanceof HTMLElement)) return;
		if (!target.matches("[data-coding-area] :is([data-transcript-scroller], [data-pane-body])")) return;
		target.toggleAttribute("data-hooty-scrolling", true);
		window.clearTimeout(timers.get(target));
		timers.set(
			target,
			window.setTimeout(() => hide(target), 700),
		);
	};
	document.addEventListener("scroll", scroll, true);
	return () => {
		document.removeEventListener("scroll", scroll, true);
		for (const [element, timer] of timers) {
			window.clearTimeout(timer);
			hide(element);
		}
	};
}

/** 画在上游列表和标题里的几个词，只能用 CSS 的 content；文字随界面语言走，由变量带过去。 */
function useWords() {
	const { t } = useMessages(messages);
	const projects = t("projects");
	const recent = t("recent");
	const settings = t("settings");
	useLayoutEffect(() => {
		const { style } = document.documentElement;
		style.setProperty("--hooty-projects", JSON.stringify(projects));
		style.setProperty("--hooty-recent", JSON.stringify(recent));
		style.setProperty("--hooty-settings", JSON.stringify(settings));
	}, [projects, recent, settings]);
}

/** 输入框里的一行：左边是工作位置，右边是模型。用量只在快用满时出现，平时到会话信息里看。 */
function ComposerFooter({ pickers, location, figures }: ComposerFooterViewProps) {
	return (
		<>
			<div className={chat.location}>{location}</div>
			<div className={chat.model}>
				{figures}
				{pickers}
			</div>
		</>
	);
}
