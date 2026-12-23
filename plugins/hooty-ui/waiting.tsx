// 哪些会话正停着等看的人回话：AI 问了问题，或者有命令、权限等着确认。只算这个人能回答的，从收件箱里读。
// 侧边栏那一行的末尾写上“等你回话”，通知也用这一份。

import { RequestInbox } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMe, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { markOf, reasonOf } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useSyncExternalStore } from "react";
import styles from "./marks.module.css";
import { Mark } from "./marks.tsx";
import { messages } from "./messages.ts";

export type Asking = {
	readonly request: string;
	readonly session: string;
	/** 会话的名字。 */
	readonly name: string;
	/** 问的是什么。 */
	readonly what: string;
};

/** 一次最多读多少条（上游一页的上限）。 */
const MOST = 100;
const REVISION = ["revision"] as const;

/** 还没读到时是 `undefined`。整个页面就一份：读的在顶栏里，用的在侧边栏和通知里。 */
let asking: readonly Asking[] | undefined;
const listeners = new Set<() => void>();

function set(next: readonly Asking[] | undefined): void {
	asking = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useAsking(): readonly Asking[] | undefined {
	return useSyncExternalStore(subscribe, () => asking);
}

/** 没有界面，只管读：收件箱一变就重新读，读到之前用上一次的。 */
export function AskingReader() {
	const me = useMe();
	const inbox = useHeld(RequestInbox, me?.kind === "person" ? {} : undefined, REVISION);
	const held = inbox.kind === "ready" ? inbox.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	useEffect(() => {
		if (held === undefined || revision === undefined) return;
		let current = true;
		void overlap((ctx) => held.plain.actionablePage({ limit: MOST }, ctx)).then((reply) => {
			if (!current || reply.kind !== "done") return;
			set(
				reply.value.rows.flatMap(({ request, conversation, place, description: what }) => {
					if (conversation === undefined) return [];
					// 位置写成“上一级 › 会话”，只要最后一段。
					const name = place.slice(place.lastIndexOf("› ") + 1).trim();
					return [{ request, session: conversation.session, name, what }];
				}),
			);
		});
		return () => {
			current = false;
		};
	}, [held, revision, overlap]);
	useEffect(() => () => set(undefined), []);
	return null;
}

/** 侧边栏里会话那一行的末尾：出错、等你回话、正在做、做完了没看；都不是就什么也不画，露出时间。 */
export function RowMark({ row }: { readonly row: RailRow }) {
	const { t } = useMessages(messages);
	const session = row.kind === "workspace" ? row.workspace : undefined;
	const waiting = useSyncExternalStore(
		subscribe,
		() => session !== undefined && asking?.some((one) => one.session === session) === true,
	);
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
