// 弹窗只持有尚未提交的草稿。不同模板保留各自输入，试聊在本地展示回答风格。
import { Button, IconButton, Input, Modal, TextArea } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ArrowUpwardIcon,
	CloseIcon,
	ErrorLine,
	type Held,
	RefreshIcon,
	useAction,
	useHeld,
	useMessages,
	useNarrowViewport,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { type ReactNode, useId, useState } from "react";
import s from "./bot.module.css";
import { BotFace, FacePicker } from "./bot-face.tsx";
import { approaches, type Bot, Bots, blank, catalog, coach, ideas, nameProblem, type Profile, plan } from "./bots.ts";
import { messages } from "./messages.ts";

const list = ["profiles", "personal"] as const;
const info = ["info"] as const;
export type Library = { hold: Held<typeof Bots, typeof list>; workspace: WorkspaceId };
export function LibraryView({
	children,
	withoutWorkspace = null,
}: {
	children: (held: Library, bots: Bot[]) => ReactNode;
	withoutWorkspace?: ReactNode;
}) {
	const place = useWorkspace(PI_WORKSPACE, info);
	const hold = useHeld(Bots, {}, list);
	if (place.kind === "failed") return <ErrorLine text={place.error} />;
	if (place.kind === "loading") return null;
	if (place.kind !== "ready" || !place.held.data.info.present) return withoutWorkspace;
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <ErrorLine text={hold.why} />;
	return children(
		{ hold: hold.held, workspace: place.held.data.info.workspace },
		catalog(hold.held.data.personal ? hold.held.data.profiles.rows : []),
	);
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
	const { t } = useMessages(messages);
	return (
		<Modal.Root
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Modal.Portal>
				<Modal.Backdrop variant="blur" />
				<Modal.Viewport>
					<Modal.Popup className={s.modal} data-hooty-bot-dialog="">
						<div className={s.head}>
							<Modal.Title>{title}</Modal.Title>
							<Modal.Close render={<IconButton aria-label={t("botClose")} />}>
								<CloseIcon />
							</Modal.Close>
						</div>
						{children}
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

const templates = { botCustom: blank, botCreative: ideas, botPlanner: plan, botCoach: coach };
export const modes = { explore: "botExplore", organize: "botOrganize", ask: "botAsk" } as const;
const samples = { explore: "botTrialExplore", organize: "botTrialOrganize", ask: "botTrialAsk" } as const;

function Preview({ profile }: { profile: Profile }) {
	const { t } = useMessages(messages);
	const [value, setValue] = useState("");
	const [said, say] = useState("");
	return (
		<section className={s.preview} aria-label={t("botTrial")}>
			<div className={s.head}>
				<strong>{t("botTrial")}</strong>
				<IconButton
					type="button"
					data-bot-reset=""
					aria-label={t("botReset")}
					onClick={() => {
						setValue("");
						say("");
					}}
				>
					<RefreshIcon />
				</IconButton>
			</div>
			<div className={s.sample} data-selectable="">
				<div className={s.large}>
					<BotFace profile={profile} />
				</div>
				<strong>{profile.name.trim() || "Bot"}</strong>
				<small>{profile.role.trim() || t(modes[profile.approach])}</small>
				{said ? (
					<>
						<div className={s.question}>{said}</div>
						<output>{t(samples[profile.approach])}</output>
					</>
				) : (
					<p>{profile.opening.trim() || t("botTry")}</p>
				)}
			</div>
			<form
				className={s.line}
				onSubmit={(event) => {
					event.preventDefault();
					if (value.trim()) {
						say(value.trim());
						setValue("");
					}
				}}
			>
				<Input
					data-bot-trial=""
					aria-label={t("botTry")}
					placeholder={t("botTry")}
					value={value}
					onChange={(event) => setValue(event.target.value)}
				/>
				<IconButton type="submit" disabled={!value.trim()} aria-label={t("botTrial")}>
					<ArrowUpwardIcon />
				</IconButton>
			</form>
			<small>{t("botTrialHint")}</small>
		</section>
	);
}

function DefaultModel({
	workspace,
	profile,
	change,
}: {
	workspace: WorkspaceId;
	profile: Profile;
	change: (patch: Partial<Profile>) => void;
}) {
	const { t } = useMessages(messages);
	const offered = useSessionModels(workspace, "new");
	return (
		<div className={s.field}>
			<div className={s.head}>
				{t("botModel")}
				<Button
					type="button"
					density="compact"
					hierarchy="tertiary"
					aria-pressed={!profile.model}
					onClick={() => change({ model: null })}
				>
					{t("botInherit")}
				</Button>
			</div>
			{offered.kind === "unavailable" ? (
				<ErrorLine text={offered.why} />
			) : offered.kind === "failed" ? (
				<ErrorLine text={offered.error} />
			) : (
				<ModelPicker
					models={offered.kind === "ready" ? offered.rows : undefined}
					value={profile.model}
					onChange={(model) => change({ model })}
					onNone={() => change({ model: null })}
				/>
			)}
		</div>
	);
}

type EditorProps = {
	library: Library;
	bots: Bot[];
	editing?: Bot | undefined;
	close: () => void;
	saved: (item: Bot) => void;
};
export function BotEditor({ library, bots, editing, close, saved }: EditorProps) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const [trial, showTrial] = useState(false);
	const [template, pick] = useState<keyof typeof templates>("botCustom");
	const [drafts, setDrafts] = useState(() => ({ ...templates, botCustom: editing?.profile ?? blank }));
	const [advanced, expand] = useState(false);
	const action = useAction(library.hold);
	const form = useId();
	const profile = drafts[template];
	const change = (patch: Partial<Profile>) =>
		setDrafts((all) => ({ ...all, [template]: { ...all[template], ...patch } }));
	const problem = nameProblem(profile.name, bots, editing?.bot);
	const save = async () => {
		if (problem) return;
		const result = await action.run((ctx) =>
			library.hold.plain.save(
				{ profile, revision: editing?.revision ?? 0, ...(editing ? { bot: editing.bot } : {}) },
				ctx,
			),
		);
		if (result.kind === "done") saved(result.value);
	};
	return (
		<Dialog title={t(editing ? "botEdit" : "botCreate")} close={close}>
			{narrow && (
				<div className={s.choices}>
					<Button type="button" aria-pressed={!trial} hierarchy="tertiary" onClick={() => showTrial(false)}>
						{t("settings")}
					</Button>
					<Button type="button" aria-pressed={trial} hierarchy="tertiary" onClick={() => showTrial(true)}>
						{t("botTrial")}
					</Button>
				</div>
			)}
			<div className={s.columns} data-trial={narrow ? trial : undefined}>
				<form
					className={s.fields}
					id={form}
					onSubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					{!editing && (
						<div className={s.choices}>
							{(["botCustom", "botCreative", "botPlanner", "botCoach"] as const).map((key) => (
								<Button
									key={key}
									type="button"
									density="compact"
									hierarchy="tertiary"
									aria-pressed={key === template}
									data-bot-template={key}
									onClick={() => pick(key)}
								>
									{t(key)}
								</Button>
							))}
						</div>
					)}
					<ProfileFields form={form} profile={profile} change={change} problem={problem} />
					<details open={advanced} onToggle={(event) => expand(event.currentTarget.open)}>
						<summary>{t("botAdvanced")}</summary>
						<label htmlFor={`${form}-instructions`} className={s.field}>
							{t("botInstructions")}
							<TextArea
								id={`${form}-instructions`}
								data-bot-instructions=""
								rows={4}
								value={profile.instructions}
								maxLength={4000}
								onValueChange={(instructions) => change({ instructions })}
							/>
						</label>
						<label htmlFor={`${form}-memory`} className={s.field}>
							{t("botMemory")}
							<TextArea
								id={`${form}-memory`}
								data-bot-memory=""
								rows={3}
								maxLength={4000}
								value={profile.memory ?? ""}
								onValueChange={(memory) => change({ memory })}
							/>
							<small>{t("botMemoryHint")}</small>
						</label>
						<label htmlFor={`${form}-opening`} className={s.field}>
							{t("botOpening")}
							<Input
								id={`${form}-opening`}
								maxLength={500}
								value={profile.opening}
								onChange={(e) => change({ opening: e.target.value })}
							/>
						</label>
						{advanced && <DefaultModel workspace={library.workspace} profile={profile} change={change} />}
					</details>
					<small>{t("botOwn")}</small>
				</form>
				<Preview profile={profile} key={template} />
			</div>
			<ErrorLine text={action.error} />
			<footer className={s.footer}>
				<Button type="button" data-bot-cancel="" hierarchy="tertiary" onClick={close}>
					{t("botCancel")}
				</Button>
				<Button
					form={form}
					type="submit"
					hierarchy="primary"
					data-bot-save=""
					disabled={!!problem || action.pending}
				>
					{t(editing ? "botSave" : "botCreate")}
				</Button>
			</footer>
		</Dialog>
	);
}

export function ProfileFields({
	form,
	profile,
	change,
	problem,
}: {
	form: string;
	profile: Profile;
	change: (patch: Partial<Profile>) => void;
	problem: ReturnType<typeof nameProblem>;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<div className={s.line}>
				<FacePicker profile={profile} change={change} />
				<label htmlFor={`${form}-name`} className={s.field}>
					{t("name")}
					<Input
						id={`${form}-name`}
						value={profile.name}
						placeholder={t("botNameHint")}
						maxLength={60}
						data-bot-name=""
						onChange={(e) => change({ name: e.target.value })}
						aria-invalid={problem === "botDuplicate"}
					/>
				</label>
			</div>
			{problem === "botDuplicate" && <ErrorLine text={t(problem)} />}
			<label htmlFor={`${form}-role`} className={s.field}>
				{t("botRole")}
				<Input
					id={`${form}-role`}
					value={profile.role}
					placeholder={t("botRoleHint")}
					maxLength={200}
					onChange={(e) => change({ role: e.target.value })}
				/>
			</label>
			<div className={s.field}>
				{t("botMode")}
				<div className={s.choices}>
					{approaches.map((mode) => (
						<Button
							key={mode}
							type="button"
							hierarchy="tertiary"
							aria-pressed={profile.approach === mode}
							onClick={() => change({ approach: mode })}
						>
							{t(modes[mode])}
						</Button>
					))}
				</div>
			</div>
		</>
	);
}
