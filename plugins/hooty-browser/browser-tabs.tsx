// 工作区标签在切换网页后仍然存在，由它跟踪标题和关闭操作，避免把画面卸载当作关闭网页。
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	plugin,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import {
	type SidePartProps,
	type SideTabNameProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import type { Engine } from "./address.ts";
import {
	BrowserDoor,
	Browsers,
	type BrowserTab,
	type TabId,
} from "./contract.ts";
import { BrowserPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { browserPlugin } from "./plugin.ts";

const web = plugin(browserPlugin.name);
const pages = web.pageSlot<readonly TabId[]>("open-pages", { initial: [] });
type PageName = string | { readonly kind: "expired" | "closed" };
const titles = web.pageSlot<Readonly<Record<string, PageName>>>("page-titles", {
	initial: {},
});
const replacing = web.pageSlot<TabId | undefined>("start-page", {
	initial: undefined,
});
const search = web.pageSlot<Engine>("search-engine", { initial: "Bing" });
const environment = web.pageSlot<string | undefined>("current-environment", {
	initial: undefined,
});
const pane = `side:${BrowserPane.part}`;
const NONE = [] as const;
const READ = ["tabs", "environments"] as const;

export function useLocalBrowser(session: SessionId) {
	const hold = useHeld(BrowserDoor, { session }, NONE);
	const door = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction(door);
	const [local, setLocal] = useState<string>();
	const [preview, enable] = useState(false);
	useEffect(() => {
		if (!door) return;
		const abort = new AbortController();
		void overlap(async (ctx) => {
			const { url } = await door.enter({}, ctx);
			const res = await fetch(url, { cache: "no-store", signal: abort.signal });
			if (!res.ok) return "";
			const value = await res.json();
			if (!abort.signal.aborted) enable(value.chromePreview === true);
			return value.remote === true ? "remote" : String(value.local ?? "");
		}).then((result) => {
			if (!abort.signal.aborted)
				setLocal(result.kind === "done" ? result.value : "");
		});
		return () => abort.abort();
	}, [door, overlap]);
	return { local, preview, door, hold };
}

export function useBrowserNavigation(
	route: SidePartProps<TabId | undefined>["route"],
	row?: BrowserTab,
) {
	const area = useSessionSide()?.area;
	const tabs = useSessionTabs();
	const [names] = usePageSlot(titles, area);
	const current = route.value && names[route.value];
	useEffect(() => {
		// 当前页在服务重启后已过期，直接把地址换成起始页，避免后退再次进入过期地址。
		if (
			typeof current === "object" &&
			current.kind === "expired" &&
			tabs?.shown === `${pane}/${route.value}`
		)
			route.replace(undefined);
	}, [current, route, tabs]);
	const [, replace] = usePageSlot(replacing, area);
	const [last, set] = usePageSlot(environment, area);
	const [engine, choose] = usePageSlot(search, area);
	const profile =
		row?.profile === "named" ? row.profileId : row ? "personal" : undefined;
	useEffect(() => {
		if (profile) set(profile);
	}, [profile, set]);
	return {
		last,
		engine,
		choose,
		show(id: TabId) {
			if (route.value) route.go(id);
			else {
				replace(id);
				route.replace(id);
			}
		},
	};
}

// 标题组件在工作区标签存在时一直挂载，切到后台只卸载画面，不会注销标签。
export function BrowserTabName({
	value,
	onName,
}: SideTabNameProps<TabId | undefined>) {
	const area = useSessionSide()?.area;
	const tabs = useSessionTabs();
	const [ids, register] = usePageSlot(pages, area);
	const [names] = usePageSlot(titles, area);
	const [next, replace] = usePageSlot(replacing, area);
	const title = value ? names[value] : undefined;
	useEffect(() => {
		if (!value) return;
		register((before) => [...before, value]);
		return () =>
			register((before) => before.toSpliced(before.indexOf(value), 1));
	}, [register, value]);
	useEffect(
		() => onName(typeof title === "string" ? title : undefined),
		[title, onName],
	);
	useEffect(() => {
		if (!tabs) return;
		const view = tabs.views.find(
			(v) => v.pane === (value ? `${pane}/${value}` : pane),
		);
		// 旧布局把网页编号存在共用标签内。恢复时同一编号可能同时挂在共用标签和独立标签上。
		if (value && (!view || ids.indexOf(value) !== ids.lastIndexOf(value))) {
			const old = tabs.views.find((v) => v.pane === pane);
			if (old && tabs.views.some((v) => v.pane.startsWith(`${pane}/`)))
				tabs.close([old.pane]);
			return;
		}
		if (!view) return;
		// 每个地址对应一个标签。首页首次导航后移除空白占位，仍用原来的分栏。
		const started = !value && next && tabs.shown === `${pane}/${next}`;
		if (started) replace(undefined);
		else if (typeof title !== "object") return;
		else if (title.kind === "expired" && view.shown) return;
		tabs.close([view.pane]);
	}, [tabs, ids, value, title, next, replace]);
	return null;
}

// 跟随同一工作区中实际存在的网页。整个会话卸载时监听者一起离开，不会关掉用户的页面。
export function BrowserTabs({ session }: { session: SessionId }) {
	const area = useSessionSide()?.area;
	const [ids] = usePageSlot(pages, area);
	const [previous, remember] = useState<readonly TabId[]>([]);
	if (!ids.length && !previous.length) return null;
	return (
		<FollowTabs
			session={session}
			ids={ids}
			previous={previous}
			remember={remember}
		/>
	);
}

function FollowTabs({
	session,
	ids,
	previous,
	remember,
}: {
	session: SessionId;
	ids: readonly TabId[];
	previous: readonly TabId[];
	remember: (ids: readonly TabId[]) => void;
}) {
	const { local, door } = useLocalBrowser(session);
	const { t } = useMessages(messages);
	const area = useSessionSide()?.area;
	const [, setNames] = usePageSlot(titles, area);
	const hold = useHeld(
		Browsers,
		door && local && local !== "remote" ? { session, local } : undefined,
		READ,
	);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	useEffect(() => {
		if (!held) return;
		const live = new Set(ids);
		const rows = new Map(held.data.tabs.rows.map((row) => [row.tab, row]));
		const env = new Map(
			held.data.environments.map((item) => [item.id, item.label]),
		);
		const names: Record<string, PageName> = {};
		for (const id of ids) {
			const row = rows.get(id);
			if (!row) continue;
			const prefix =
				row.profile === "named"
					? `${env.get(row.profileId) ?? t("envNamed")} · `
					: "";
			names[id] =
				prefix +
				(row.private
					? t("privateMode")
					: row.title || row.origin || t("newTab"));
		}
		setNames((before) => {
			for (const id of ids) {
				if (rows.has(id)) continue;
				// 首次订阅核实恢复的编号。其后新窗口通知可能先于列表到达，不能误关。
				if (!previous.length) names[id] = { kind: "expired" };
				else if (before[id] !== undefined)
					names[id] =
						typeof before[id] === "string" ? { kind: "closed" } : before[id];
			}
			if (
				ids.length === Object.keys(before).length &&
				ids.every((id) => names[id] === before[id])
			)
				return before;
			return names;
		});
		if (ids === previous) return;
		remember(ids);
		for (const tab of previous) {
			if (!live.has(tab) && rows.has(tab))
				void overlap((ctx) => held.plain.close({ tab }, ctx));
		}
	}, [ids, previous, remember, held, overlap, setNames, t]);
	useEffect(() => () => setNames({}), [setNames]);
	return null;
}
