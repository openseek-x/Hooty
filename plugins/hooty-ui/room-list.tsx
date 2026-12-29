// 侧栏和设置共享同一个目录。票号本身不含群标识，撤销读权时旧标题和摘要一起消失。
import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, GroupIcon, useAction, useHeld, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import s from "./bot.module.css";
import { messages } from "./messages.ts";
import { RoomIndex, RoomSummary, roomParts } from "./room.ts";

const item = ["item"] as const;
const index = ["passes"] as const;
function Row({ ticket, current }: { ticket: string; current?: string }) {
	const links = useLinks();
	const hold = useHeld(RoomSummary, { ticket }, item);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const row = hold.kind === "ready" && hold.held.data.item;
	if (!row) return null;
	const { name, code } = roomParts(row.title);
	return (
		<div className={s.row}>
			<button
				type="button"
				className={s.open}
				title={row.title}
				data-room-open={row.session}
				aria-current={current === row.session ? "page" : undefined}
				aria-label={row.title}
				onClick={() => links.open({ kind: "workspace", workspace: row.session })}
			>
				<GroupIcon />
				<span className={s.info}>
					<span>
						<b>{name}</b>
						<small>{code}</small>
					</span>
					<small>{row.preview}</small>
				</span>
			</button>
		</div>
	);
}
export function RoomList({ at }: { at?: "rail" | "settings" }) {
	const { t } = useMessages(messages);
	const route = useRoute();
	const current = route.kind === "target" || route.kind === "at" ? route.target.workspace : undefined;
	const hold = useHeld(RoomIndex, {}, index);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (!held?.data.passes.rows.length) return null;
	return (
		<div className={at ? `${s.rooms} ${at === "rail" ? s.rail : s.manage}` : s.rooms}>
			<div className={s.head}>{t("botRoomHere")}</div>
			{held.data.passes.rows.map(({ ticket }) => (
				<Row key={ticket} ticket={ticket} current={current} />
			))}
			{held.data.passes.moreAfter && (
				<Button
					hierarchy="tertiary"
					density="compact"
					disabled={action.pending}
					onClick={() => void action.run((ctx) => held.plain.more(ctx))}
				>
					{t("roomOlder")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}
