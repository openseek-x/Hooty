// 每个列表共用一张资料卡。只使用当前群的成员与 Bot 公开资料，不读取个人设置。
import { CopyButton, IconButton } from "@earendil-works/elanor-react";
import { CloseIcon, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	isValidElement,
	type ReactNode,
	type RefCallback,
	useCallback,
	useContext,
	useRef,
} from "react";
import { modes } from "./bot-editor.tsx";
import { MAIN, type PublicBot } from "./bots.ts";
import { messages } from "./messages.ts";
import { type Participant, type RoomInfo, roomParts } from "./room.ts";
import { RoomAvatar } from "./room-avatar.tsx";
import s from "./room-profile.module.css";

type Identity = { speaker: PublicBot; room?: undefined } | { speaker: PublicBot | Participant; room: RoomInfo };
const ProfileAnchor = createContext<RefCallback<HTMLElement> | null>(null);

export function ProfileCards({ children }: { children: ReactNode }) {
	const popup = usePopup();
	const { onOpenChange } = popup;
	const pinned = useRef(false);
	// 无论预览停留了多久，首次点击都固定资料。固定后，路过其他署名不切换对象。
	const change = useCallback(
		(open: boolean, details?: { event: Event; reason?: string; cancel?: () => void }) => {
			const press = details?.reason === "trigger-press";
			if (popup.open && pinned.current && details?.reason === "trigger-hover") return details.cancel?.();
			if (!open && press && !pinned.current) {
				pinned.current = true;
				return details.cancel?.();
			}
			pinned.current = open && press;
			onOpenChange(open, details);
		},
		[onOpenChange, popup.open],
	);
	// 多入口弹层会保留上次内容。撤权、移除或撤回导致当前入口卸载时，同步关掉资料卡。
	const anchor = useCallback(
		(node: HTMLElement | null) => {
			if (!node) return;
			return () => {
				if (node.ariaExpanded === "true") onOpenChange(false);
			};
		},
		[onOpenChange],
	);
	return (
		<Popover.Root popup={{ ...popup, onOpenChange: change }}>
			{({ payload }) => (
				<>
					<ProfileAnchor value={anchor}>{children}</ProfileAnchor>
					<Popover.Portal>
						<Popover.Positioner sideOffset={6}>
							<Popover.Popup className={s.card} data-room-profile="">
								{isValidElement(payload) && payload}
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				</>
			)}
		</Popover.Root>
	);
}

export function ProfileButton(props: Identity & { children?: ReactNode; className?: string }) {
	const { t } = useMessages(messages);
	const { speaker, children, className } = props;
	return (
		<Popover.Trigger
			ref={useContext(ProfileAnchor)}
			type="button"
			className={className ? `${s.trigger} ${className}` : s.trigger}
			openOnHover
			payload={<Profile {...props} />}
			aria-label={t("roomProfile", speaker.name)}
			data-room-identity={"bot" in speaker ? "bot" : "person"}
		>
			{children ?? (
				<>
					<RoomAvatar speaker={speaker} />
					<strong>{speaker.name}</strong>
				</>
			)}
		</Popover.Trigger>
	);
}

function Profile({ speaker, room }: Identity) {
	const { t } = useMessages(messages);
	const bot = "bot" in speaker;
	const own = !bot && speaker.person === room?.me;
	const group = room && roomParts(room.title);
	return (
		<>
			<div className={s.head}>
				<RoomAvatar speaker={speaker} />
				<div className={s.title}>
					<Popover.Title data-selectable="">{speaker.name}</Popover.Title>
					<small>
						{bot ? (speaker.bot === MAIN ? t("botMain") : room ? t("botRoom") : "Bot") : t("roomMember")}
						{own && ` · ${t("you")}`}
					</small>
				</div>
				<CopyButton aria-label={t("roomCopyName")} title={t("roomCopyName")} value={speaker.name} />
				<Popover.Close render={<IconButton aria-label={t("botClose")} data-room-profile-close="" />}>
					<CloseIcon />
				</Popover.Close>
			</div>
			{bot && speaker.role && <Popover.Description data-selectable="">{speaker.role}</Popover.Description>}
			<dl className={s.facts} data-selectable="">
				{bot && (
					<>
						<dt>{t("botMode")}</dt>
						<dd>{t(modes[speaker.approach])}</dd>
					</>
				)}
				{group && (
					<>
						<dt>{t("botRoomHere")}</dt>
						<dd>
							{group.name} <span>{group.code}</span>
						</dd>
					</>
				)}
				{!bot && room && (own || room.editBots) && (
					<>
						<dt>{t("roomPaperAccess")}</dt>
						<dd>
							{t(
								own
									? room.write
										? "roomCanWrite"
										: "roomReadOnly"
									: room.readOnly?.includes(speaker.person)
										? "roomReadOnly"
										: "roomWriteWithSend",
							)}
						</dd>
					</>
				)}
			</dl>
		</>
	);
}
