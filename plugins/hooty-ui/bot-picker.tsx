// 新会话的选择在首条消息交接前绑定。已有会话只显示服务端确认的回答者。
import { Button } from "@earendil-works/elanor-react";
import type { PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CheckIcon,
	EditIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	Menu,
	useAction,
	useHeld,
	useHost,
	useMe,
	useMessages,
	usePeople,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { type PrepareSession, StartSessionSetup } from "@earendil-works/pi-roam/v1/web/coding";
import { useMainConversation, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useContext, useLayoutEffect, useState } from "react";
import s from "./bot.module.css";
import { BotEditor, type Library, LibraryView } from "./bot-editor.tsx";
import { BotFace } from "./bot-face.tsx";
import { useOpen } from "./bot-library.tsx";
import { PaperLink } from "./bot-paper.tsx";
import { type Bot, type BotId, MAIN, type PublicBot, SessionBot, visibleBot } from "./bots.ts";
import { messages } from "./messages.ts";
import { SharedLink } from "./shared-panel.tsx";

type Personal = { library: Library; bots: Bot[] };
type PickerProps = {
	choices: PublicBot[];
	selected: BotId;
	choose: (bot: BotId) => void;
	personal?: Personal;
	busy?: boolean;
	start?: boolean;
};
function Picker({ choices, selected, choose, personal, busy, start }: PickerProps) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const popup = usePopup();
	const current = choices.find((item) => item.bot === selected);
	const editing = personal?.bots.find((item) => item.bot === selected);
	const quick = start && selected === MAIN;
	const label = quick ? t("botPersonal") : current?.name;
	return (
		<>
			{quick &&
				choices.slice(1, 3).map((item) => (
					<Button
						type="button"
						key={item.bot}
						density="compact"
						hierarchy="tertiary"
						iconStart={<BotFace profile={item} />}
						data-bot-quick={item.bot}
						onClick={() => choose(item.bot)}
					>
						<span className={s.label}>{item.name}</span>
					</Button>
				))}
			{quick && choices.length === 3 ? (
				<Button
					density="compact"
					type="button"
					hierarchy="tertiary"
					iconStart={<AddIcon />}
					data-bot-inline-new=""
					onClick={() => sheet.open("new")}
				>
					{t("botCreate")}
				</Button>
			) : (
				<Menu.Root popup={popup}>
					<Menu.Trigger
						disabled={busy}
						render={
							<Button
								type="button"
								aria-label={`${t("botChoose")} · ${label}`}
								hierarchy="tertiary"
								density="compact"
								data-bot-picker={selected}
								iconEnd={<KeyboardArrowDownIcon />}
								iconStart={current && !quick ? <BotFace profile={current} /> : undefined}
							/>
						}
					>
						<span className={s.label}>{label}</span>
					</Menu.Trigger>
					<Menu.Portal>
						<Menu.Positioner align="start" side="top" sideOffset={6}>
							<Menu.Popup>
								<Menu.Group>
									<Menu.GroupLabel>{t(personal ? "botPersonal" : "botRoom")}</Menu.GroupLabel>
									{!personal && <Menu.GroupLabel>{t("botRoomMention")}</Menu.GroupLabel>}
									{choices.map((item) => (
										<Menu.Item
											key={item.bot}
											data-bot-pick={item.bot}
											icon={<BotFace profile={item} />}
											endAdornment={item.bot === selected ? <CheckIcon /> : undefined}
											onClick={() => choose(item.bot)}
										>
											<span className={s.label}>{item.name}</span>
										</Menu.Item>
									))}
								</Menu.Group>
								{personal && editing && selected !== MAIN && (
									<Menu.Item icon={<EditIcon />} onClick={() => sheet.open("edit")}>
										{t("botEdit")}
									</Menu.Item>
								)}
								{personal && (
									<Menu.Item icon={<AddIcon />} onClick={() => sheet.open("new")}>
										{t("botCreate")}
									</Menu.Item>
								)}
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			)}
			{personal && (sheet.isOpen("new") || sheet.isOpen("edit")) && (
				<BotEditor
					{...personal}
					editing={sheet.isOpen("edit") ? editing : undefined}
					close={sheet.close}
					saved={(item) => {
						if (sheet.isOpen("new")) choose(item.bot);
						if (sheet.isOpen("edit") || sheet.isOpen("new")) sheet.close();
					}}
				/>
			)}
		</>
	);
}

function NewPicker({ setup }: { setup: Set<PrepareSession> }) {
	const [bot, setBot] = useState(MAIN);
	const host = useHost<PiRoamPrincipal>();
	useLayoutEffect(() => {
		if (bot === MAIN) return;
		const apply: PrepareSession = async (session, ctx) => {
			const ref = await host.get(SessionBot, { session }, ctx);
			try {
				await ref.choose({ bot }, ctx);
			} finally {
				ref.release();
			}
		};
		setup.add(apply);
		return () => {
			setup.delete(apply);
		};
	}, [host, bot, setup]);
	return (
		<LibraryView>
			{(library, bots) =>
				library.hold.data.personal && (
					<div className={s.shortcuts} data-bot-shortcuts="">
						<Picker
							choices={bots.map(visibleBot)}
							selected={bot}
							start
							choose={setBot}
							personal={{ library, bots }}
						/>
					</div>
				)
			}
		</LibraryView>
	);
}

function NewTopic({ library, bot }: { library: Library; bot: BotId }) {
	const { t } = useMessages(messages);
	const { open, busy, error } = useOpen(library);
	return (
		<>
			<Button
				type="button"
				density="compact"
				hierarchy="tertiary"
				disabled={busy}
				data-bot-topic=""
				onClick={() => void open({ bot, kind: "topic" })}
			>
				{t("botTopic")}
			</Button>
			<ErrorLine text={error} />
		</>
	);
}

// 输入框首次能点击时就留出一行工具栏，等待当前会话和回答者时不改变落点。
const pendingRow = <div className={s.shortcuts} aria-hidden="true" />;
const discussion = ["discussion"] as const;
const selection = ["chat", "shared", "editable"] as const;
function ChatPicker({ session }: { session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionBot, { session }, selection);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "loading") return pendingRow;
	if (!held) return null;
	const { chat, shared, editable } = held.data;
	const choose = (bot: BotId) => void action.run((ctx) => held.plain.choose({ bot }, ctx));
	const current = chat.members.find((item) => item.bot === chat.selected);
	return (
		<div className={s.shortcuts} data-bot-active={chat.selected}>
			{chat.group && (
				<small data-bot-room={session} title={t("botRoomMention")}>
					{t("botRoomHere")} · {session.slice(-6)}
				</small>
			)}
			{shared && <small data-bot-audience="">{t("botTeam")}</small>}
			{!editable ? (
				<span className={s.label}>{current?.name ?? "Hooty"}</span>
			) : chat.group ? (
				<Picker choices={chat.members} selected={chat.selected} choose={choose} busy={action.pending} />
			) : (
				<LibraryView>
					{(library, bots) =>
						library.hold.data.personal && (
							<>
								<Picker
									choices={bots.map(visibleBot)}
									selected={chat.selected}
									choose={choose}
									busy={action.pending}
									personal={{ library, bots }}
								/>
								<NewTopic library={library} bot={chat.selected} />
							</>
						)
					}
				</LibraryView>
			)}
			{!shared && !chat.group && <PaperLink />}
			{shared && !chat.group && <SharedLink key={session} session={session} />}
			<ErrorLine text={action.error} />
		</div>
	);
}

function Current({ session, where }: { session: SessionId; where: ComposerButtonProps["where"] }) {
	const main = useMainConversation(session);
	const scope = useHeld(SessionBot, { session }, discussion);
	if (scope.kind === "failed") return <ErrorLine text={scope.error} />;
	if (main.kind === "loading" || scope.kind === "loading") return pendingRow;
	if (scope.kind !== "ready" || scope.held.data.discussion !== "none") return null;
	return main.kind === "ready" && main.main === where.conversation ? <ChatPicker session={session} /> : null;
}
// 选项目时就收起会继承其他读者的个人入口，避免发出首条消息才发现不能绑定。
function StartScope({ where, setup }: { where: ComposerButtonProps["where"]; setup: Set<PrepareSession> }) {
	const me = useMe();
	const people = usePeople(where.workspace);
	const nearest = useNearestDefaults(where.workspace);
	if (people.kind === "failed") return <ErrorLine text={people.error} />;
	if (me?.kind !== "person" || people.kind !== "ready" || nearest.kind !== "ready") return null;
	const inherited = people.rows.some(
		({ party, owner }) =>
			(owner || nearest.defaults?.shared !== false) && (party.kind !== "person" || party.person !== me.person),
	);
	return inherited ? null : <NewPicker setup={setup} />;
}
export function BotPicker({ where }: ComposerButtonProps) {
	const setup = useContext(StartSessionSetup);
	if (where.session) return <Current key={where.session} session={where.session} where={where} />;
	return setup ? <StartScope key={where.workspace} where={where} setup={setup} /> : null;
}
