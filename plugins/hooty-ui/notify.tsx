// AI 做完、出错、等人回话时，发一条系统通知。正看着那个会话就不发。
// `Notifier` 没有界面，挂在顶栏里，页面开着它就在；关掉所有 Hooty 页面就收不到了。

import { Button } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useLinks, useMe, useMessages, useSelection, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useEffectEvent, useRef } from "react";
import { messages } from "./messages.ts";
import styles from "./notify.module.css";
import { changesOf, type Known } from "./notify-changes.ts";
import { send, turnOff, turnOn, useNotifyState } from "./notify-switch.ts";
import { hooty } from "./plugin.ts";
import { RecentSessions } from "./recent-sessions.ts";
import { useAsking } from "./waiting.tsx";

const INFO = ["info"] as const;
/** 问句太长时只放开头这么多字。 */
const BODY_MAX = 120;

export function Notifier() {
	const me = useMe();
	const on = useNotifyState() === "on";
	const pi = useWorkspace(on ? ("" as WorkspaceId) : undefined, INFO);
	const info = pi.kind === "ready" ? pi.held.data.info : undefined;
	return on && me?.kind === "person" && info?.present === true ? <Watch key={me.person} pi={info.workspace} /> : null;
}

function Watch({ pi }: { readonly pi: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const watched = useWatched();
	const notify = useEffectEvent(async (session: string, title: string, body: string, tag: string) => {
		if (await watched(session)) return;
		const onOpen = () => links.open({ kind: "workspace", workspace: session as WorkspaceId });
		send({ title, body, tag: `hooty-${tag}`, onOpen });
	});

	const sessions = useSelection(RecentSessions, { workspace: pi, screen: hooty.id("notifier") });
	const rows = sessions.kind === "ready" ? sessions.rows : undefined;
	const known = useRef<Known>(new Map());
	useEffect(() => {
		if (rows === undefined) return;
		const seen = rows.map(({ row, name, attention, summary }) => {
			const answered = summary?.answeredAt;
			return { session: row, name, attention, answeredAt: typeof answered === "number" ? answered : 0 };
		});
		const next = changesOf(known.current, seen);
		known.current = next.known;
		for (const { kind, session, name, at } of next.changes)
			void notify(session, name, t(kind === "done" ? "notifyDone" : "notifyFailed"), `${session}-${kind}-${at}`);
	}, [rows, t]);

	// 打开通知时已经在等的，列表上看得到，不补发；之后多出来的才提醒。
	const asking = useAsking();
	const asked = useRef<ReadonlySet<string>>(undefined);
	useEffect(() => {
		if (asking === undefined) {
			asked.current = undefined;
			return;
		}
		const before = asked.current;
		asked.current = new Set(asking.map(({ request }) => request));
		if (before === undefined) return;
		for (const { request, session, name, what } of asking) {
			if (before.has(request)) continue;
			const short = what.length > BODY_MAX ? `${what.slice(0, BODY_MAX)}…` : what;
			void notify(session, name, t("notifyWaiting", short), request);
		}
	}, [asking, t]);
	return null;
}

const CHANNEL = "hooty.watching";
/** 问别的标签页时最多等多久。 */
const REPLY_MS = 150;

/** 有没有哪个标签页正开在最前面、看着某个会话。 */
function useWatched(): (session: string) => Promise<boolean> {
	const route = useRoute();
	const shown = route.kind === "target" || route.kind === "at" ? route.target.workspace : undefined;
	const here = useEffectEvent((session: string) => shown === session && !document.hidden && document.hasFocus());
	const channel = useRef<BroadcastChannel>(undefined);
	useEffect(() => {
		const open = new BroadcastChannel(CHANNEL);
		channel.current = open;
		open.addEventListener("message", ({ data }) => {
			if (typeof data?.ask === "string" && here(data.ask)) open.postMessage({ watching: data.ask });
		});
		return () => open.close();
	}, []);
	return async (session) => {
		if (here(session)) return true;
		const open = channel.current;
		if (open === undefined) return false;
		return new Promise((done) => {
			const listen = ({ data }: MessageEvent) => {
				if (data?.watching === session) finish(true);
			};
			const finish = (watching: boolean) => {
				clearTimeout(timer);
				open.removeEventListener("message", listen);
				done(watching);
			};
			const timer = setTimeout(() => finish(false), REPLY_MS);
			open.addEventListener("message", listen);
			open.postMessage({ ask: session });
		});
	};
}

/** 第一次等 AI 干活时，在输入框下面问一句要不要通知；答过就不再出现。只在有停止按钮时显示（见样式）。 */
export function NotifyNudge() {
	const { t } = useMessages(messages);
	const turn = useTurnOn();
	if (useNotifyState() !== "ask") return null;
	return (
		<div className={styles.nudge} data-hooty-nudge="">
			<span>{t("notifyNudge")}</span>
			<Button density="compact" hierarchy="secondary" onClick={turn} type="button">
				{t("notifyTurnOn")}
			</Button>
			<Button density="compact" hierarchy="tertiary" onClick={turnOff} type="button">
				{t("notifyNo")}
			</Button>
		</div>
	);
}

/** 打开通知，带上试发的那一条。 */
export function useTurnOn(): () => void {
	const { t } = useMessages(messages);
	return () => void turnOn({ title: t("notifyTrialTitle"), body: t("notifyTrial") });
}
