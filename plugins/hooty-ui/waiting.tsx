// 哪些会话正停着等看的人回话：AI 问了问题，或者有命令、权限等着确认。只算这个人能回答的，从收件箱里读。
// 侧边栏那一行的末尾写上“等你回话”，通知也用这一份。

import { type RequestId, RequestInbox } from "@earendil-works/pi-roam/v1";
import {
	PageConnection,
	plugin,
	slotOf,
	useAction,
	useHeld,
	useHost,
	useMe,
	useMessages,
	usePageSlot,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { markOf, reasonOf } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useSyncExternalStore } from "react";
import styles from "./marks.module.css";
import { Mark } from "./marks.tsx";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";

export type Asking = {
	readonly request: RequestId;
	readonly session: string;
	/** 会话的名字。 */
	readonly name: string;
	/** 问的是什么。 */
	readonly what: string;
};

/** 一次最多读多少条（上游一页的上限）。 */
const MOST = 100;
const REVISION = ["revision"] as const;

/** 只在当前页面和当前人员之间共享，断线、退出、撤权或读取失败时撤下旧提示。 */
const Pending = plugin(hooty.name).pageSlot<
	| { kind: "ready"; rows: readonly Asking[]; sessions: Readonly<Record<string, boolean>> }
	| { kind: "failed"; error: string }
	| { kind: "unavailable"; why: string | undefined }
	| undefined
>("waiting", { initial: undefined });

function usePerson() {
	const me = useMe();
	return me?.kind === "person" ? me.person : undefined;
}

export function useWaiting() {
	return usePageSlot(Pending, usePerson())[0];
}

export function useAsking(): readonly Asking[] | undefined {
	const state = useWaiting();
	return state?.kind === "ready" ? state.rows : undefined;
}

/** 收件箱只提供修订号和分页方法，与上游收件箱一样，修订变化时读取当前页。 */
export function AskingReader() {
	const person = usePerson();
	const [, set] = usePageSlot(Pending, person);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const inbox = useHeld(RequestInbox, person === undefined ? undefined : {}, REVISION);
	const held = inbox.kind === "ready" ? inbox.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const error = inbox.kind === "failed" ? inbox.error : undefined;
	const why = inbox.kind === "unavailable" ? inbox.why : undefined;
	useEffect(() => {
		if (!connected || held === undefined || revision === undefined) {
			if (connected && error !== undefined) set({ kind: "failed", error });
			else if (connected && inbox.kind === "unavailable") set({ kind: "unavailable", why });
			else set(undefined);
			return;
		}
		let current = true;
		void overlap((ctx) => held.plain.actionablePage({ limit: MOST }, ctx)).then((reply) => {
			if (!current) return;
			if (reply.kind === "failed") {
				set({ kind: "failed", error: reply.error });
				return;
			}
			const rows = reply.value.rows.flatMap(({ request, conversation, place, description: what }) => {
				if (conversation === undefined) return [];
				// 位置写成“上一级 › 会话”，只要最后一段。
				const name = place.slice(place.lastIndexOf("› ") + 1).trim();
				return [{ request, session: conversation.session, name, what }];
			});
			set({ kind: "ready", rows, sessions: Object.fromEntries(rows.map(({ session }) => [session, true])) });
		});
		return () => {
			current = false;
		};
	}, [held, revision, overlap, connected, set, error, why, inbox.kind]);
	useEffect(() => () => set(undefined), [set]);
	return null;
}

/** 侧边栏里会话那一行的末尾：出错、等你回话、正在做、做完了没看；都不是就什么也不画，露出时间。 */
export function RowMark({ row }: { readonly row: RailRow }) {
	const { t } = useMessages(messages);
	const session = row.kind === "workspace" ? row.workspace : undefined;
	const pending = slotOf(useHost(), Pending, usePerson());
	const waiting = useSyncExternalStore(pending.subscribe, () => {
		const state = pending.read();
		return session !== undefined && state?.kind === "ready" && state.sessions[session] === true;
	});
	if (row.kind !== "workspace" || row.presence.kind !== "present") return null;
	const status = markOf(row.presence);
	// 光睁大眼睛和“正在做”分不清，把字写出来。
	if (waiting && status !== "failed")
		return (
			<span className={styles.waiting} data-hooty-waiting="">
				{t("waiting")}
				<span className={styles.wide} />
			</span>
		);
	return status === "idle" ? null : <Mark reason={reasonOf(row.presence)} status={status} />;
}
