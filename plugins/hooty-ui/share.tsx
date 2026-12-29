// 会话的“共享”放到顶上右边，不再占输入框上方一行。谁在看、共享给几个人、是不是私有，仍写在按钮上和提示里。
// 点开的还是上游的共享面板。会话被放进别的页面里时没有顶栏可用，按钮留在原处。

import { Button, Tooltip } from "@earendil-works/elanor-react";
import { HOOTY_CLOUD, idOf, type PersonId, PI_WORKSPACE, type SessionId } from "@earendil-works/pi-roam/v1";
import { RadiusAccount } from "@earendil-works/pi-roam/v1/radius";
import { SessionHere as Here, SessionPresence } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	LockIcon,
	PersonIcon,
	Share,
	SheetFrame,
	useHeld,
	useMe,
	useMessages,
	useNarrowViewport,
	usePeople,
	useSheet,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useHostedView } from "@earendil-works/pi-roam/v1/web/kit";
import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { Invite } from "./bot-library.tsx";
import { SessionBot } from "./bots.ts";
import { messages } from "./messages.ts";
import styles from "./shell.module.css";

export const SHARE_ITEM = "hooty.share";
const SHEET = "hooty-share";

// 记录顶栏当前是否已挂载，方便组件测试与内嵌分栏判断能否把入口投到顶栏。
let titleBarCount = 0;
const titleBarListeners = new Set<() => void>();
const notifyTitleBar = () => {
	for (const listener of titleBarListeners) listener();
};
const subscribeTitleBar = (listener: () => void) => {
	titleBarListeners.add(listener);
	return () => {
		titleBarListeners.delete(listener);
	};
};
export function useRegisterTitleBar() {
	useLayoutEffect(() => {
		titleBarCount += 1;
		notifyTitleBar();
		return () => {
			titleBarCount -= 1;
			notifyTitleBar();
		};
	}, []);
}
export function useTitleBarReady(): boolean {
	return useSyncExternalStore(
		subscribeTitleBar,
		() => titleBarCount > 0,
		() => false,
	);
}

const ACCOUNT = ["account"] as const;

export function useSharing() {
	const list = useThings(PI_WORKSPACE, { kind: RadiusAccount });
	const id = list.kind === "ready" ? list.rows.map((row) => idOf(RadiusAccount, row)).find(Boolean) : undefined;
	const state = useThing(RadiusAccount, PI_WORKSPACE, id, ACCOUNT);
	if (list.kind === "loading" || (id !== undefined && state.kind === "loading")) return false;
	const account = state.kind === "ready" ? state.held.data.account : undefined;
	return account === undefined || account.status === "signedOut" || HOOTY_CLOUD.supports("sharing", account.gateway);
}

export function SessionShare({ session }: { readonly session: SessionId }) {
	return useSharing() ? <ShareButton session={session} /> : null;
}

function ShareButton({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const hosted = useHostedView();
	const sheet = useSheet();
	const me = useMe();
	const reader = me?.kind === "person" ? me.person : undefined;
	const presence = useHeld(SessionPresence, { session }, COUNT);
	const place = useWorkspace(session, INFO);
	const people = usePeople(session);
	// 自己也算在场，减掉。
	const others = presence.kind === "ready" ? Math.max(0, presence.held.data.count - 1) : 0;
	const info = place.kind === "ready" ? place.held.data.info : undefined;
	const mayShare = place.kind === "ready" && place.held.can.share !== undefined;
	const secret = info?.present === true && info.private;
	// 只数直接加到这个会话上的人和群组，不算所有者和自己（上游同一条规则）。
	const granted =
		people.kind === "ready"
			? people.rows.filter(
					({ from, owner, party }) =>
						from === null &&
						!owner &&
						(party.kind === "group" || (party.kind === "person" && party.person !== reader)),
				).length
			: 0;
	const facts = [
		...(secret ? [t("private")] : []),
		...(others > 0 ? [t("here", others)] : []),
		...(granted > 0 ? [t("access", granted)] : []),
	];
	const button =
		mayShare || others > 0 || granted > 0 ? (
			<Tooltip.Root>
				<Tooltip.Trigger
					render={
						<Button
							aria-label={[t("share"), ...facts].join(" · ")}
							className={styles.share}
							data-coding-here={String(others)}
							data-coding-here-granted={String(granted)}
							density="compact"
							hierarchy="tertiary"
							onClick={() => sheet.open(SHEET)}
						/>
					}
				>
					{secret ? <LockIcon data-coding-here-glyph="lock" /> : narrow ? <PersonIcon /> : null}
					{narrow ? null : t("share")}
					{others > 0 ? <span className={styles.others}>{others}</span> : null}
				</Tooltip.Trigger>
				<Tooltip.Portal>
					<Tooltip.Positioner side="bottom">
						<Tooltip.Popup>{facts.length > 0 ? facts.join(" · ") : t("share")}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
		) : null;
	return (
		<>
			{hosted ? button : <TitleBarItem id={SHARE_ITEM}>{button}</TitleBarItem>}
			{sheet.isOpen(SHEET) ? (
				<SheetFrame onClose={sheet.close} title={t("share")}>
					<SharePanel reader={reader} session={session} />
				</SheetFrame>
			) : null}
		</>
	);
}

/** 上游的共享面板，加上谁正在看（只在打开时才读整份名单）。 */
function SharePanel({ session, reader }: { readonly session: SessionId; readonly reader: PersonId | undefined }) {
	const { t } = useMessages(messages);
	const bot = useHeld(SessionBot, { session }, ["chat", "discussion"] as const);
	const hold = useHeld(Here, { session }, LIST);
	const rows = hold.kind === "ready" ? hold.held.data.list.rows : undefined;
	const here = useMemo(
		() => new Set<PersonId>([...(reader === undefined ? [] : [reader]), ...(rows ?? []).map((row) => row.person)]),
		[rows, reader],
	);
	return (
		<>
			<ErrorLine text={hold.kind === "failed" ? hold.error : hold.kind === "unavailable" ? hold.why : undefined} />
			{bot.kind === "ready" && !bot.held.data.chat.group && <Invite source={{ session, excerpt: "" }} />}
			{bot.kind === "ready" && bot.held.data.discussion !== "none" && <p>{t("roomAccess")}</p>}
			<Share here={here} inSheet workspace={session} />
		</>
	);
}

const COUNT = ["count"] as const;
const INFO = ["info"] as const;
const LIST = ["list"] as const;
