// 管理、侧栏共用真实会话。新建入口决定保存后去哪里，输入框不跳转到主聊天。
import { Button, IconButton, Input, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { type PersonId, PickerList, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	CheckIcon,
	ChevronRightIcon,
	EditIcon,
	ErrorLine,
	GroupIcon,
	KeyboardArrowDownIcon,
	Menu,
	RowNote,
	SmartToyIcon,
	useAction,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	useNarrowViewport,
	usePopup,
	useScreenId,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { firstOffered, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useId, useLayoutEffect, useRef, useState } from "react";
import s from "./bot.module.css";
import { BotEditor, Dialog, type Library, LibraryView } from "./bot-editor.tsx";
import { BotFace } from "./bot-face.tsx";
import { Badge, usePending } from "./bot-inbox.tsx";
import { PAPER_LIMIT } from "./bot-work.ts";
import { BOT_LIMIT, type Bot, type BotId, MAIN, type PublicBot, visibleBot } from "./bots.ts";
import { messages } from "./messages.ts";
import mobile from "./mobile.module.css";
import { RoomList } from "./room-list.tsx";

export function useOpen(library: Library) {
	const action = useAction(library.hold);
	const links = useLinks();
	const screen = useScreenId();
	const current = useRef<string>(undefined);
	useLayoutEffect(() => {
		current.current = screen;
		return () => {
			current.current = undefined;
		};
	}, [screen]);
	const models = useSessionModels(library.workspace, "new");
	const nearest = useNearestDefaults(library.workspace);
	const model =
		nearest.kind === "ready" && nearest.defaults?.model
			? nearest.defaults.model
			: firstOffered(models.kind === "ready" ? models.rows : undefined);
	const open = async (
		value:
			| { kind: "home" | "topic"; bot: BotId }
			| { kind: "group"; name: string; bots: BotId[]; people: PersonId[]; from?: SessionId; excerpt?: string },
	) => {
		const result = await action.run<{ session: SessionId }>((ctx) =>
			value.kind === "group"
				? library.hold.plain.createRoom(
						{
							name: value.name,
							bots: value.bots,
							people: value.people,
							...(value.from ? { from: value.from } : {}),
							...(value.excerpt ? { excerpt: value.excerpt } : {}),
							model,
						},
						ctx,
					)
				: library.hold.plain.start({ ...value, model }, ctx),
		);
		if (result.kind === "done" && current.current === screen) {
			links.open({ kind: "workspace", workspace: result.value.session }, { kind: "app", app: CodingApp });
			return true;
		}
		return false;
	};
	return {
		open,
		error:
			action.error ??
			(nearest.kind === "failed"
				? nearest.error
				: models.kind === "failed"
					? models.error
					: models.kind === "unavailable"
						? models.why
						: undefined),
		busy: action.pending || models.kind !== "ready" || nearest.kind !== "ready",
	};
}

const peopleFields = ["list"] as const;
function PeopleField({
	workspace,
	people,
	change,
	disabled,
}: {
	workspace: WorkspaceId;
	people: PersonId[];
	change: (v: PersonId[]) => void;
	disabled: boolean;
}) {
	const me = useMe();
	const { t } = useMessages(messages);
	const hold = useHeld(PickerList, { workspace, purpose: "people" }, peopleFields);
	if (hold.kind === "loading") return <small>{t("roomLoading")}</small>;
	if (hold.kind !== "ready") return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
	const members = hold.held.data.list.rows.flatMap(({ party, name }) =>
		party.kind === "person" && me?.kind === "person" && party.person !== me.person
			? [{ person: party.person, name }]
			: [],
	);
	return (
		<fieldset className={s.members} disabled={disabled}>
			<legend>
				{t("roomPeople")} · {people.length}
			</legend>
			{!members.length && <small>{t("roomPeopleNone")}</small>}
			{members.map(({ person, name }) => {
				const on = people.includes(person);
				return (
					<button
						type="button"
						key={person}
						aria-pressed={on}
						data-room-person={person}
						disabled={!on && people.length === 32}
						className={s.open}
						onClick={() => change(on ? people.filter((p) => p !== person) : [...people, person])}
					>
						<span className={s.info}>
							<b>{name}</b>
							{members.some((p) => p.name === name && p.person !== person) && <small>{person.slice(-6)}</small>}
						</span>
						<span className={s.tick}>{on && <CheckIcon />}</span>
					</button>
				);
			})}
		</fieldset>
	);
}
type Origin = { session: SessionId; excerpt: string } | { session: SessionId; bots: PublicBot[] };
export function Invite({
	source,
	icon = false,
	bar = false,
	className,
}: {
	source: Origin | { session: SessionId; selection: () => string };
	icon?: boolean;
	bar?: boolean;
	className?: string;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const [visible, show] = useState<Origin>();
	const open = () => show("selection" in source ? { session: source.session, excerpt: source.selection() } : source);
	const place = useWorkspace(source.session, []);
	if (place.kind !== "ready" || !place.held.can.share) return null;
	const trigger = icon ? (
		<IconButton
			type="button"
			aria-label={t("roomInvite")}
			title={t("roomInvite")}
			data-transcript-action="invite"
			onClick={open}
		>
			<GroupIcon />
		</IconButton>
	) : bar ? (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<Button
						type="button"
						hierarchy="tertiary"
						density="compact"
						className={className}
						aria-label={t("roomInvite")}
						data-room-invite=""
						iconStart={<GroupIcon />}
						onClick={open}
					/>
				}
			>
				{narrow ? null : t("roomInvite")}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="bottom">
					<Tooltip.Popup>{t("roomInvite")}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	) : (
		<Button
			type="button"
			hierarchy="tertiary"
			density="compact"
			className={className}
			data-room-invite=""
			iconStart={<GroupIcon />}
			onClick={open}
		>
			{t("roomInvite")}
		</Button>
	);
	return (
		<>
			{trigger}
			{visible && (
				<LibraryView>
					{(library) => (
						<NewRoom
							library={library}
							bots={"bots" in visible ? visible.bots : []}
							origin={visible}
							close={() => show(undefined)}
						/>
					)}
				</LibraryView>
			)}
		</>
	);
}
function NewRoom({
	library,
	bots,
	close,
	origin,
}: {
	library: Library;
	bots: PublicBot[];
	close: () => void;
	origin?: Origin;
}) {
	const { t } = useMessages(messages);
	const field = useId();
	const snippet = useId();
	const [name, setName] = useState("");
	const [selected, select] = useState<BotId[]>(origin ? bots.map((b) => b.bot) : [MAIN]);
	const [people, setPeople] = useState<PersonId[]>([]);
	const copying = origin && "excerpt" in origin;
	const [excerpt, setExcerpt] = useState(copying ? origin.excerpt : "");
	const { open, busy, error } = useOpen(library);
	const valid =
		name.trim() &&
		(copying ? excerpt.trim() && excerpt.length <= PAPER_LIMIT : selected.length) &&
		(!origin || people.length);
	const submit = async () => {
		if (
			valid &&
			!busy &&
			(await open({
				kind: "group",
				name,
				bots: selected,
				people,
				...(origin ? { from: origin.session } : {}),
				...(copying ? { excerpt } : {}),
			}))
		)
			close();
	};
	return (
		<Dialog
			title={t(origin ? "roomInvite" : "botGroup")}
			close={() => {
				if (!busy) close();
			}}
		>
			<form
				className={s.fields}
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<label htmlFor={field} className={s.field}>
					{t("botGroupName")}
					<Input
						id={field}
						value={name}
						data-bot-room-name=""
						placeholder={t("botRoomHint")}
						disabled={busy}
						maxLength={100}
						onChange={(e) => setName(e.target.value)}
					/>
				</label>
				{copying ? (
					<label className={s.field} htmlFor={snippet}>
						{t("roomExcerpt")}
						<TextArea
							id={snippet}
							rows={6}
							maxLength={PAPER_LIMIT}
							data-room-excerpt=""
							value={excerpt}
							disabled={busy}
							onValueChange={setExcerpt}
							placeholder={t("roomMessage")}
						/>
					</label>
				) : (
					<fieldset className={s.members} aria-label={t("botRoom")}>
						<div className={s.head}>
							<strong>{t("botRoom")}</strong>
							<small>
								{t("botRoomCount")} {selected.length}
							</small>
						</div>
						{bots.map((item) => {
							const on = selected.includes(item.bot);
							return (
								<button
									key={item.bot}
									type="button"
									data-room-bot={item.bot}
									className={s.open}
									aria-label={item.name}
									aria-pressed={on}
									disabled={busy || (!on && selected.length === BOT_LIMIT)}
									onClick={() =>
										select(on ? selected.filter((bot) => bot !== item.bot) : [...selected, item.bot])
									}
								>
									<BotFace profile={item} />
									<span className={s.info}>
										<b>{item.name}</b>
										{item.role && <small>{item.role}</small>}
									</span>
									<span className={s.tick}>{on && <CheckIcon />}</span>
								</button>
							);
						})}
					</fieldset>
				)}
				<PeopleField people={people} change={setPeople} workspace={library.workspace} disabled={busy} />
				{selected.length === BOT_LIMIT && <small>{t("botRoomLimit")}</small>}
				<small>{t(copying ? "roomInviteHelp" : origin || people.length ? "roomNewHelp" : "botRoomScope")}</small>
				<ErrorLine text={error} />
				<div className={s.footer}>
					<Button type="button" hierarchy="tertiary" onClick={close}>
						{t("botCancel")}
					</Button>
					<Button type="submit" hierarchy="primary" data-bot-room-create="" disabled={!valid || busy}>
						{t(people.length ? "roomCreate" : "botGroup")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}

function AddMenu({ open }: { open: (key: string) => void }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger render={<IconButton aria-label={t("botSettings")} density="compact" data-bot-add="" />}>
				<AddIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="start" sideOffset={5}>
					<Menu.Popup>
						<Menu.Item icon={<SmartToyIcon />} data-bot-new="" onClick={() => open("new")}>
							{t("botCreate")}
						</Menu.Item>
						<Menu.Item icon={<GroupIcon />} data-bot-group="" onClick={() => open("room")}>
							{t("botGroup")}
						</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

function Directory({ library, bots, at }: { library: Library; bots: Bot[]; at: "rail" | "settings" }) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const [editing, edit] = useState<Bot>();
	const [expanded, expand] = useState(true);
	const [all, showAll] = useState(false);
	const { busy, open, error } = useOpen(library);
	const { byBot, error: inboxError } = usePending();
	const rail = at === "rail";
	if (!library.hold.data.personal)
		return (
			<section className={rail ? s.rail : s.manage} data-bot-list={at}>
				<Button
					density="compact"
					hierarchy="tertiary"
					iconStart={<GroupIcon />}
					data-bot-group=""
					onClick={() => sheet.open("room")}
				>
					{t("botGroup")}
				</Button>
				{!rail && <RowNote>{t("botPersonalDevice")}</RowNote>}
				<RoomList at={at} />
				{sheet.isOpen("room") && <NewRoom library={library} bots={bots.map(visibleBot)} close={sheet.close} />}
			</section>
		);
	const shown = rail && !all ? bots.filter((item, index) => index < 4 || byBot.has(item.bot)) : bots;
	return (
		<section aria-label={t("botSettings")} className={rail ? s.rail : s.manage} data-bot-list={at}>
			<div className={s.head}>
				{rail ? (
					<Button
						density="compact"
						hierarchy="tertiary"
						aria-expanded={expanded}
						onClick={() => expand(!expanded)}
						iconStart={expanded ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
					>
						Bot
					</Button>
				) : (
					<strong>{t("botPersonal")}</strong>
				)}
				<div className={s.line}>
					{rail ? (
						<Button
							density="compact"
							hierarchy="tertiary"
							data-bot-manage=""
							onClick={() => openModalRoute(MeModalRoute, meRoute.format({ kind: "section", name: "bots" }))}
						>
							{t("botManage")}
						</Button>
					) : (
						<>
							<Button density="compact" hierarchy="tertiary" onClick={() => sheet.open("room")}>
								{t("botGroup")}
							</Button>
							<Button
								density="compact"
								data-bot-settings-new=""
								hierarchy="secondary"
								onClick={() => sheet.open("new")}
							>
								{t("botCreate")}
							</Button>
						</>
					)}
					{rail && (
						<AddMenu
							open={(key) => {
								expand(true);
								sheet.open(key);
							}}
						/>
					)}
				</div>
			</div>
			{expanded &&
				shown.map((item) => (
					<div className={s.row} key={item.bot}>
						<button
							type="button"
							className={s.open}
							data-bot-chat={item.bot}
							disabled={busy}
							aria-label={`${t("botChat")} · ${item.profile.name}`}
							onClick={() => void open({ kind: "home", bot: item.bot })}
						>
							<BotFace profile={visibleBot(item)} />
							<span className={s.info}>
								<span>
									<b>{item.profile.name}</b>
									{item.bot === MAIN && <small>{t("botMain")}</small>}
									{byBot.has(item.bot) && <Badge bot={item.bot} tickets={byBot.get(item.bot)!} />}
								</span>
								{item.profile.role && <small>{item.profile.role}</small>}
							</span>
						</button>
						{!rail && item.bot !== MAIN && (
							<IconButton
								aria-label={`${t("botEdit")} · ${item.profile.name}`}
								data-bot-edit={item.bot}
								onClick={() => {
									edit(item);
									sheet.open("edit");
								}}
							>
								<EditIcon />
							</IconButton>
						)}
						{!rail && (
							<Button
								density="compact"
								hierarchy="tertiary"
								disabled={busy}
								onClick={() => void open({ kind: "home", bot: item.bot })}
							>
								{t("botChat")}
							</Button>
						)}
					</div>
				))}
			{rail && expanded && (all || bots.length > shown.length) && (
				<Button hierarchy="tertiary" density="compact" onClick={() => showAll(!all)}>
					{t(all ? "botLess" : "botMore")}
				</Button>
			)}
			{expanded && <RoomList />}
			<ErrorLine text={error ?? inboxError} />
			{(sheet.isOpen("new") || sheet.isOpen("edit")) && (
				<BotEditor
					library={library}
					bots={bots}
					editing={sheet.isOpen("edit") ? editing : undefined}
					close={sheet.close}
					saved={(item) => {
						if (!sheet.isOpen("new") && !sheet.isOpen("edit")) return;
						sheet.close();
						if (rail) void open({ kind: "home", bot: item.bot });
					}}
				/>
			)}
			{sheet.isOpen("room") && <NewRoom library={library} bots={bots.map(visibleBot)} close={sheet.close} />}
		</section>
	);
}

// 仅获群会话授权的同事也能查自己的群，个人目录仍要求进入本机工作区。
function BotDirectory({ at }: { at: "rail" | "settings" }) {
	return (
		<LibraryView withoutWorkspace={<RoomList at={at} />}>
			{(library, bots) => <Directory library={library} bots={bots} at={at} />}
		</LibraryView>
	);
}
export function BotRail() {
	return <BotDirectory at="rail" />;
}
export function BotSettings() {
	return <BotDirectory at="settings" />;
}

/** 手机端 Bot 分段：复用个人 Bot 数据，使用手机玻璃卡片排版，不重复渲染群聊和桌面按钮。 */
export function MobileBots() {
	const { t } = useMessages(messages);
	return (
		<LibraryView withoutWorkspace={<RowNote>{t("mobileNoAccess")}</RowNote>}>
			{(library, bots) =>
				library.hold.data.personal ? (
					<MobileBotList library={library} bots={bots} />
				) : (
					<RowNote>{t("botPersonalDevice")}</RowNote>
				)
			}
		</LibraryView>
	);
}

function MobileBotList({ library, bots }: { library: Library; bots: Bot[] }) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const [editing, edit] = useState<Bot>();
	const { busy, open, error } = useOpen(library);
	const { byBot, error: inboxError } = usePending();
	return (
		<section aria-label={t("botSettings")} data-bot-list="mobile">
			<div className={mobile.sectionHead}>
				<h2>{t("botPersonal")}</h2>
				<Button
					density="compact"
					data-bot-settings-new=""
					hierarchy="secondary"
					iconStart={<AddIcon />}
					onClick={() => sheet.open("new")}
				>
					{t("botCreate")}
				</Button>
			</div>
			<div className={mobile.card}>
				{bots.map((item) => (
					<div className={mobile.botRow} key={item.bot}>
						<button
							type="button"
							className={mobile.row}
							data-bot-chat={item.bot}
							disabled={busy}
							aria-label={`${t("botChat")} · ${item.profile.name}`}
							onClick={() => void open({ kind: "home", bot: item.bot })}
						>
							<span className={mobile.botAvatar}>
								<BotFace profile={visibleBot(item)} />
							</span>
							<span className={mobile.copy}>
								<span className={mobile.titleRow}>
									<strong>{item.profile.name}</strong>
									{item.bot === MAIN && <span className={mobile.pillTag}>{t("botMain")}</span>}
									{byBot.has(item.bot) && <Badge bot={item.bot} tickets={byBot.get(item.bot)!} />}
								</span>
								{item.profile.role && <small>{item.profile.role}</small>}
							</span>
							{item.bot === MAIN && <ChevronRightIcon />}
						</button>
						{item.bot !== MAIN && (
							<IconButton
								aria-label={`${t("botEdit")} · ${item.profile.name}`}
								data-bot-edit={item.bot}
								onClick={() => {
									edit(item);
									sheet.open("edit");
								}}
							>
								<EditIcon />
							</IconButton>
						)}
					</div>
				))}
			</div>
			<ErrorLine text={error ?? inboxError} />
			{(sheet.isOpen("new") || sheet.isOpen("edit")) && (
				<BotEditor
					library={library}
					bots={bots}
					editing={sheet.isOpen("edit") ? editing : undefined}
					close={sheet.close}
					saved={() => {
						if (!sheet.isOpen("new") && !sheet.isOpen("edit")) return;
						sheet.close();
					}}
				/>
			)}
		</section>
	);
}

export function MobileGroups() {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	return (
		<>
			<LibraryView>
				{(library, bots) => (
					<div className={mobile.sectionAction}>
						<Button
							className={mobile.cta}
							hierarchy="secondary"
							data-hooty-mobile-group=""
							iconStart={<GroupIcon />}
							onClick={() => sheet.open("room")}
						>
							{t("botGroup")}
						</Button>
						{sheet.isOpen("room") && (
							<NewRoom library={library} bots={bots.map(visibleBot)} close={sheet.close} />
						)}
					</div>
				)}
			</LibraryView>
			<RoomList at="mobile" />
		</>
	);
}
