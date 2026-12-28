// 侧边栏的头和脚。上面是标志和收起按钮，下面是头像、收件箱、设置。
// 中间的列表由宿主渲染，rail.module.css 控制窄栏与悬停预览，shell.module.css 调整列表样式。

import { IconButton, Sidebar, Tooltip } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	DockToRightIcon,
	homePath,
	InboxIcon,
	Menu,
	PersonIcon,
	SettingsIcon,
	useLinkHref,
	useMe,
	useMessages,
	useNarrowViewport,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, PersonInitial } from "@earendil-works/pi-roam/v1/web/chrome";
import type { RailFootModel } from "@earendil-works/pi-roam/v1/web/coding";
import { useModalRouteHref } from "@earendil-works/pi-roam/v1/web/kit";
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef } from "react";
import { type HootyHost, hootyHost } from "./host.ts";
import { messages } from "./messages.ts";
import styles from "./rail.module.css";
import { openSettingsHome } from "./settings.tsx";
import shell from "./shell.module.css";

/** 标志（回首页）和收起按钮。手机上侧边栏是抽屉，不需要收起。 */
export function RailHead() {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const narrow = useNarrowViewport();
	return (
		<div className={styles.head} data-hooty-rail-head="">
			<a className={styles.brand} data-coding-pi-mark="" href={href(homePath([]))}>
				<span className={shell.homeLabel}>{t("home")}</span>
			</a>
			{narrow ? null : <Toggle collapsed={false} label={t("collapse")} />}
		</div>
	);
}

/** 侧边栏底部。收起时竖排，并多一个展开按钮。 */
export function RailFoot({ model }: { readonly model: RailFootModel }) {
	const { t } = useMessages(messages);
	const { frame, settings, inbox } = model;
	const compact = frame.kind === "sidebar" && frame.collapsed;
	const side = compact ? "inline-end" : "top";
	const foot = useRef<HTMLDivElement>(null);
	useRailPreview(foot, compact);
	useKeepFocus(foot, compact);
	const host = hootyHost();
	return (
		<div className={styles.foot} data-coding-rail-foot="" data-compact={compact ? "" : undefined} ref={foot}>
			{compact ? null : <You compact={false} things={model.things} />}
			{host === undefined ? null : <Version host={host} side={side} />}
			{inbox === undefined ? null : (
				<Tip label={inbox.tip} side={side}>
					<IconButton
						aria-current={inbox.pressed ? "page" : undefined}
						aria-label={inbox.label}
						aria-pressed={inbox.pressed}
						data-coding-inbox-entry=""
						density="compact"
						onClick={inbox.toggle}
					>
						<span className={styles.inbox}>
							<InboxIcon />
							{inbox.waiting ? (
								<span aria-hidden="true" className={styles.dot} data-coding-inbox-badge="" />
							) : null}
						</span>
					</IconButton>
				</Tip>
			)}
			{settings === undefined ? null : (
				<Tip label={t("settings")} side={side}>
					<IconButton
						aria-label={t("settings")}
						data-coding-pi-settings=""
						density="compact"
						onClick={() => openSettingsHome(frame.kind === "drawer")}
					>
						<SettingsIcon />
					</IconButton>
				</Tip>
			)}
			{compact ? <Toggle collapsed label={t("expand")} /> : null}
			{compact ? <You compact things={model.things} /> : null}
		</div>
	);
}

/** 头像和名字：点开是个人资料，以及侧边栏里显示哪些东西（上游原来放在底部的开关，去掉了“全部”那档）。 */
function You({ compact, things }: { readonly compact: boolean; readonly things: RailFootModel["things"] }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const me = useMe();
	const modalHref = useModalRouteHref();
	const name = me?.kind === "person" ? me.name : undefined;
	const { shown, show } = things;
	// “全部”会把全局和每个项目的设置条目都列在侧边栏里，这些已经在设置弹窗里了。以前选过它的，画出来之前换成下一档。
	useLayoutEffect(() => {
		if (shown === "all") show("content");
	}, [shown, show]);
	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger
				render={
					<button
						aria-label={t("account", name ?? t("you"))}
						className={styles.you}
						data-coding-things-switch={shown}
						data-hooty-you=""
						type="button"
					/>
				}
			>
				{name === undefined ? <PersonIcon /> : <PersonInitial name={name} size="small" />}
				<span className={styles.name}>{name ?? t("you")}</span>
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="start" side={compact ? "inline-end" : "top"} sideOffset={6}>
					<Menu.Popup data-hooty-you-menu="">
						{name === undefined ? null : (
							<>
								<Menu.LinkItem
									closeOnClick
									data-account-me=""
									href={modalHref(MeModalRoute)}
									icon={<PersonIcon />}
								>
									{t("profile")}
								</Menu.LinkItem>
								<Menu.Separator />
							</>
						)}
						<Menu.Group>
							<Menu.GroupLabel>{t("show")}</Menu.GroupLabel>
							{SHOWN.map(({ value, label }) => (
								<Menu.Item
									aria-checked={shown === value}
									closeOnClick
									data-hooty-show={value}
									endAdornment={shown === value ? <CheckIcon /> : undefined}
									key={value}
									onClick={() => show(value)}
									role="menuitemradio"
								>
									{t(label)}
								</Menu.Item>
							))}
						</Menu.Group>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

/** 应用版本；点一下让应用检查更新。只有 macOS 应用里有，浏览器里不显示。 */
function Version({
	host,
	side,
}: {
	readonly host: HootyHost;
	readonly side: ComponentProps<typeof Tooltip.Positioner>["side"];
}) {
	const { t } = useMessages(messages);
	return (
		<Tip label={t("checkUpdates")} side={side}>
			<button
				aria-label={t("checkUpdatesVersion", `v${host.version}`)}
				className={styles.version}
				data-hooty-version=""
				onClick={() => host.checkForUpdates()}
				type="button"
			>
				v{host.version}
			</button>
		</Tip>
	);
}

const SHOWN = [
	{ value: "none", label: "showNone" },
	{ value: "content", label: "showContent" },
] as const;

function Toggle({ collapsed, label }: { readonly collapsed: boolean; readonly label: string }) {
	return (
		<Tip label={label} side={collapsed ? "inline-end" : "bottom"}>
			<Sidebar.Trigger
				aria-expanded={!collapsed}
				aria-label={label}
				// biome-ignore lint/a11y/useValidAriaValues: 与上游侧栏一致，用 aria-expanded 表示展开状态，清除 Elanor 默认的按下状态。
				aria-pressed={undefined}
				className={styles.toggle}
				data-coding-rail-collapse=""
			>
				<DockToRightIcon aria-hidden="true" />
			</Sidebar.Trigger>
		</Tip>
	);
}

function Tip({
	label,
	side,
	children,
}: {
	readonly label: string;
	readonly side: ComponentProps<typeof Tooltip.Positioner>["side"];
	readonly children: ReactNode;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children as ComponentProps<typeof Tooltip.Trigger>["render"]} />
			<Tooltip.Portal>
				<Tooltip.Positioner side={side}>
					<Tooltip.Popup data-coding-tip="">{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

/** 收起按钮也在侧栏内，直接移到窄栏时可能没有 pointerenter。只用鼠标移动触发，避免原地弹回或误触。 */
function useRailPreview(foot: { readonly current: HTMLElement | null }, compact: boolean) {
	useLayoutEffect(() => {
		if (!compact) return;
		const sidebar = foot.current?.closest("[data-coding-sidebar]");
		if (!(sidebar instanceof HTMLElement)) return;
		const preview = (event: PointerEvent) => {
			if (event.pointerType === "mouse") sidebar.toggleAttribute("data-hooty-preview", true);
		};
		const leave = () => sidebar.removeAttribute("data-hooty-preview");
		sidebar.addEventListener("pointermove", preview);
		sidebar.addEventListener("pointerleave", leave);
		return () => {
			sidebar.removeEventListener("pointermove", preview);
			sidebar.removeEventListener("pointerleave", leave);
			leave();
		};
	}, [compact, foot]);
}

/**
 * 收起和展开是两个按钮，一个在头、一个在脚。用键盘按下后把焦点交给另一个，不让它跟着消失的按钮丢掉。
 */
function useKeepFocus(foot: { readonly current: HTMLElement | null }, compact: boolean) {
	const before = useRef(compact);
	const held = useRef(false);
	useLayoutEffect(() => {
		if (before.current === compact) return;
		before.current = compact;
		const sidebar = foot.current?.closest("[data-coding-sidebar]");
		const active = document.activeElement;
		const had = held.current || (active?.matches("[data-coding-rail-collapse]") ?? false);
		if (!had) return;
		const next = compact ? foot.current : sidebar?.querySelector("[data-hooty-rail-head]");
		next?.querySelector<HTMLElement>("[data-coding-rail-collapse]")?.focus();
	}, [compact, foot]);
	useLayoutEffect(() => {
		const element = foot.current;
		if (element === null) return;
		const note = (event: FocusEvent) => {
			held.current =
				event.type === "focusin" &&
				event.target instanceof Element &&
				event.target.closest("[data-coding-rail-collapse]") !== null;
		};
		element.addEventListener("focusin", note);
		return () => element.removeEventListener("focusin", note);
	}, [foot]);
}
