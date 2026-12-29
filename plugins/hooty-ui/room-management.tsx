// 确认框只留目标编号。名称、原文与权限都取自当前群，另一端已处理时不能用旧内容继续提交。
import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { DeleteIcon, ErrorLine, useAction, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useId, useState } from "react";
import modal from "./bot.module.css";
import { Dialog, ProfileFields } from "./bot-editor.tsx";
import { BotFace } from "./bot-face.tsx";
import { type BotId, blank, folded, MAIN, mainBot, type PublicBot } from "./bots.ts";
import { messages } from "./messages.ts";
import s from "./room.module.css";
import { roomParts } from "./room.ts";
import type { RoomHold } from "./room-panel.tsx";
import { ProfileButton } from "./room-profile.tsx";

export type Management =
	| { kind: "member"; previous?: PublicBot }
	| { kind: "bots" }
	| { kind: "remove"; bot: BotId }
	| { kind: "recall"; source: string };

export function ManageRoom({
	session,
	held,
	view,
	show,
	close,
}: {
	session: SessionId;
	held: RoomHold;
	view: Management;
	show: (next: Management) => void;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const { info, thread } = held.data;
	const { name, code } = roomParts(info.title);
	const place = useWorkspace(view.kind === "recall" ? undefined : session, []);
	const mayRemove = place.kind === "ready" && place.held.can.share !== undefined;
	const action = useAction(held);
	if (view.kind === "member")
		return (
			<GroupEditor
				held={held}
				previous={view.previous}
				back={() => show({ kind: "bots" })}
				permitted={view.previous ? !!info.editBots : mayRemove}
			/>
		);
	const target =
		view.kind === "remove"
			? info.bots.find((b) => b.bot === view.bot)?.name
			: view.kind === "recall"
				? thread.rows.find((r) => r.id === view.source)?.text
				: undefined;
	const allowed = !!target && (view.kind === "remove" ? mayRemove : info.send);
	const title = t(view.kind === "bots" ? "roomDetails" : view.kind === "remove" ? "roomRemoveBot" : "roomRecall");
	async function confirm() {
		if (!allowed || view.kind === "member" || view.kind === "bots" || action.pending) return;
		const result = await action.run((ctx) =>
			view.kind === "remove"
				? held.plain.removeBot({ bot: view.bot }, ctx)
				: held.plain.recall({ source: view.source }, ctx),
		);
		if (result.kind === "done") close();
	}
	return (
		<Dialog title={title} close={close}>
			<div className={modal.fields}>
				<div className={s.identity} title={info.title}>
					<small className={s.clip}>{name}</small>
					<small className={s.code} data-room-code="">
						{code}
					</small>
				</div>
				{view.kind === "bots" ? (
					<>
						<div className={s.section}>
							<div className={s.sectionHead}>
								<strong>{t("roomMembers")}</strong>
								<small>{info.people.length}</small>
							</div>
							{mayRemove && (
								<small>
									{t("roomPaperAccess")} · {t("roomDraftHint")}
								</small>
							)}
							{info.people.map((p) => {
								const readOnly = !!info.readOnly?.includes(p.person);
								return (
									<div className={modal.line} key={p.person} data-room-member-person={p.person}>
										<ProfileButton speaker={p} room={info} />
										{mayRemove ? (
											<Button
												type="button"
												density="compact"
												hierarchy="tertiary"
												data-room-access={p.person}
												aria-pressed={!readOnly}
												aria-label={`${t("roomCanWrite")} ${p.name}`}
												disabled={action.pending}
												onClick={() =>
													void action.run((ctx) =>
														held.plain.paperAccess({ person: p.person, write: readOnly }, ctx),
													)
												}
											>
												{t(readOnly ? "roomReadOnly" : "roomCanWrite")}
											</Button>
										) : (
											readOnly && <small>{t("roomReadOnly")}</small>
										)}
									</div>
								);
							})}
						</div>
						<div className={s.section}>
							<div className={s.sectionHead}>
								<strong>{t("roomBots")}</strong>
								<small>{info.bots.length}</small>
							</div>
							{info.bots.length === 0 && <small data-room-no-bots="">{t("roomNoBots")}</small>}
							{info.bots.map((bot) => (
								<div className={modal.line} key={bot.bot} data-room-member={bot.bot}>
									<ProfileButton speaker={bot} room={info}>
										<BotFace profile={bot} />
										<span className={modal.info}>
											<strong>{bot.name}</strong>
											{bot.role && <small>{bot.role}</small>}
										</span>
									</ProfileButton>
									{info.editBots && bot.bot !== MAIN && (
										<Button
											type="button"
											hierarchy="tertiary"
											density="compact"
											data-room-edit={bot.bot}
											onClick={() => show({ kind: "member", previous: bot })}
										>
											{t("botEdit")}
										</Button>
									)}
									{mayRemove && (
										<Button
											type="button"
											hierarchy="tertiary"
											semantic="negative"
											density="compact"
											iconStart={<DeleteIcon />}
											data-room-remove={bot.bot}
											aria-label={`${t("roomRemove")} ${bot.name}`}
											onClick={() => show({ kind: "remove", bot: bot.bot })}
										>
											{t("roomRemove")}
										</Button>
									)}
								</div>
							))}
							{mayRemove && (
								<div className={modal.choices}>
									<Button
										type="button"
										density="compact"
										data-room-create-bot=""
										disabled={action.pending}
										onClick={() => show({ kind: "member" })}
									>
										{t("botCreate")}
									</Button>
									{!info.bots.some((b) => b.bot === MAIN) && (
										<Button
											type="button"
											density="compact"
											disabled={action.pending}
											onClick={() => void action.run((ctx) => held.plain.saveBot({ kind: "main" }, ctx))}
										>
											{t("roomMain")}
										</Button>
									)}
								</div>
							)}
						</div>
						<ErrorLine text={action.error} />
					</>
				) : (
					<>
						<strong className={s.clip} title={target}>
							{target}
						</strong>
						<span className={s.wrap}>{t(view.kind === "remove" ? "roomRemoveHint" : "roomRecallHint")}</span>
						<ErrorLine
							text={
								action.error ||
								(!allowed && !action.pending && (view.kind === "recall" || place.kind !== "loading")
									? t("roomStale")
									: undefined)
							}
						/>
						<div className={modal.footer}>
							<Button
								type="button"
								hierarchy="tertiary"
								disabled={action.pending}
								onClick={() => (view.kind === "remove" ? show({ kind: "bots" }) : close())}
							>
								{t("botCancel")}
							</Button>
							<Button
								type="button"
								hierarchy="primary"
								semantic="negative"
								data-room-accept={view.kind}
								disabled={!allowed || action.pending}
								onClick={() => void confirm()}
							>
								{t(view.kind === "remove" ? "roomRemove" : "roomRecall")}
							</Button>
						</div>
					</>
				)}
			</div>
		</Dialog>
	);
}

function GroupEditor({
	held,
	previous,
	permitted,
	back,
}: {
	held: RoomHold;
	previous: PublicBot | undefined;
	permitted: boolean;
	back: () => void;
}) {
	const { t } = useMessages(messages);
	const form = useId();
	const [draft, set] = useState(() => ({ ...blank, ...previous }));
	const action = useAction(held);
	const { bots } = held.data.info;
	const key = folded(draft.name);
	const problem = !key
		? "botEmpty"
		: key === folded(mainBot.profile.name) || bots.some((b) => b.bot !== previous?.bot && folded(b.name) === key)
			? "botDuplicate"
			: undefined;
	const save = async () => {
		if (!permitted || problem || action.pending) return;
		const { name, role, approach, color, shape, mood } = draft;
		const profile = { name, role, approach, color, shape, mood };
		const result = await action.run((ctx) =>
			held.plain.saveBot(previous ? { kind: "edit", previous, profile } : { kind: "create", profile }, ctx),
		);
		if (result.kind === "done") back();
	};
	return (
		<Dialog title={t(previous ? "botEdit" : "botCreate")} close={back}>
			<form
				className={modal.fields}
				onSubmit={(e) => {
					e.preventDefault();
					void save();
				}}
			>
				<strong className={s.clip}>{held.data.info.title}</strong>
				<small>{t("roomBotScope")}</small>
				<ProfileFields
					form={form}
					profile={draft}
					change={(patch) => set((p) => ({ ...p, ...patch }))}
					problem={problem}
				/>
				<ErrorLine text={!permitted ? t("roomStale") : action.error} />
				<div className={modal.footer}>
					<Button type="button" hierarchy="tertiary" disabled={action.pending} onClick={back}>
						{t("botCancel")}
					</Button>
					<Button
						type="submit"
						hierarchy="primary"
						data-room-save-bot=""
						disabled={!permitted || !!problem || action.pending}
					>
						{t("botSave")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
