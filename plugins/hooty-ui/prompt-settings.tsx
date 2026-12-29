// 常用提示词设置页：三列等高卡片网格、新建 Markdown 模板、真实内容详情弹窗、底部双列来源开关。

import { Button, CopyButton, Input, TextArea } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	HOME_FOLDER,
	offered,
	PromptFiles,
	type Template,
	type TemplateSource,
	type TemplatesId,
	TemplatesKind,
	TemplatesList,
	type TemplatesSwitches,
	unpickable,
} from "@earendil-works/pi-roam/v1/prompt";
import {
	AddIcon,
	ChevronRightIcon,
	ConfirmSheet,
	DeleteIcon,
	DraftIcon,
	ErrorLine,
	FolderIcon,
	inEffectOf,
	type Owned,
	PersonIcon,
	RowHeading,
	RowList,
	RowNote,
	SearchIcon,
	SheetFrame,
	SwitchRow,
	useAction,
	useHeld,
	useManagedThings,
	useMessages,
	useThing,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useMemo, useState } from "react";
import { messages } from "./messages.ts";
import { usePromptLocation } from "./prompt-location.ts";
import cards from "./settings-cards.module.css";
import { InEffect } from "./settings-parts.tsx";

type ScopeFilter = "all" | "project" | "user";

const SWITCH_FIELDS = ["user", "project"] as const;
const LOOKED = ["looked"] as const;
const CAN_WRITE = ["canWrite"] as const;

type HeldPromptFiles = Extract<
	ReturnType<typeof useHeld<typeof PromptFiles, typeof CAN_WRITE>>,
	{ readonly kind: "ready" }
>["held"];

/** 常用提示词设置主区域：无生效配置时回退到上游添加流程。 */
export function PromptsSection({ workspace }: { readonly workspace: WorkspaceId }) {
	const hold = useManagedThings(workspace, { kind: TemplatesKind });
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const row = inEffectOf(hold.rows, TemplatesKind.name);
	if (row === undefined) return <InEffect kind={TemplatesKind} workspace={workspace} />;
	return <PromptsLoaded readOnly={row.from !== null} thing={row.thing as TemplatesId} workspace={workspace} />;
}

function PromptsLoaded({
	workspace,
	thing,
	readOnly,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: TemplatesId;
	readonly readOnly: boolean;
}) {
	const hold = useThing(TemplatesKind, workspace, thing, SWITCH_FIELDS);
	const location = usePromptLocation(workspace);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const switches = hold.held.data;
	const save = readOnly ? undefined : hold.held.can.edit?.set;
	return (
		<div className={cards.pageStack} data-hooty-prompts="">
			{location.kind === "at" ? (
				<PromptsAtLocation
					folder={location.folder}
					machine={location.machine}
					switches={switches}
					workspace={workspace}
				/>
			) : location.kind === "failed" ? (
				<ErrorLine text={location.error} />
			) : null}
			<TemplateSources held={hold.held} save={save} switches={switches} />
		</div>
	);
}

function PromptsAtLocation({
	workspace,
	machine,
	folder,
	switches,
}: {
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly folder: string;
	readonly switches: TemplatesSwitches;
}) {
	const { t } = useMessages(messages);
	const listHold = useHeld(TemplatesList, { workspace, machine, folder }, LOOKED);
	const filesHold = useHeld(PromptFiles, { workspace, machine, folder }, CAN_WRITE);
	const [scope, setScope] = useState<ScopeFilter>("all");
	const [query, setQuery] = useState("");
	const [detailPath, setDetailPath] = useState<string>();
	const [creating, setCreating] = useState(false);

	const canWrite = filesHold.kind === "ready" && filesHold.held.data.canWrite;
	const filesApi = filesHold.kind === "ready" ? filesHold.held : undefined;
	const looked = listHold.kind === "ready" ? listHold.held.data.looked : undefined;

	const { allTemplates, activePaths } = useMemo(() => {
		if (looked?.kind !== "found") return { allTemplates: [] as readonly Template[], activePaths: new Set<string>() };
		const pickable = looked.templates.filter(({ name }) => unpickable(name) === undefined);
		const { offered: activeOffered } = offered(pickable, switches);
		return {
			allTemplates: pickable,
			activePaths: new Set(activeOffered.map(({ path }) => path)),
		};
	}, [looked, switches]);

	const needle = query.trim().toLowerCase();
	const visible = useMemo(
		() =>
			allTemplates.filter((item) => {
				if (scope !== "all" && item.source !== scope) return false;
				if (needle === "") return true;
				return (
					item.name.toLowerCase().includes(needle) ||
					`/${item.name}`.toLowerCase().includes(needle) ||
					item.description.toLowerCase().includes(needle) ||
					item.path.toLowerCase().includes(needle)
				);
			}),
		[allTemplates, scope, needle],
	);

	const projectCount = allTemplates.filter((item) => item.source === "project").length;
	const userCount = allTemplates.filter((item) => item.source === "user").length;
	const activeTemplate = detailPath === undefined ? undefined : allTemplates.find((item) => item.path === detailPath);

	return (
		<>
			<div className={cards.heroBar}>
				<p className={cards.heroCopy}>{t("promptsSummary", activePaths.size)}</p>
				{canWrite && filesApi !== undefined ? (
					<Button
						data-hooty-prompt-new=""
						density="compact"
						hierarchy="secondary"
						iconStart={<AddIcon />}
						onClick={() => setCreating(true)}
					>
						{t("promptNew")}
					</Button>
				) : null}
			</div>

			<div className={cards.toolbar}>
				<fieldset aria-label={t("prompts")} className={cards.segments}>
					{(
						[
							["all", t("skillFilterAll", allTemplates.length)],
							["project", t("skillFilterProject", projectCount)],
							["user", t("skillFilterUser", userCount)],
						] as const
					).map(([value, label]) => (
						<button aria-pressed={scope === value} key={value} onClick={() => setScope(value)} type="button">
							{label}
						</button>
					))}
				</fieldset>
				<div className={cards.inlineSearch}>
					<SearchIcon />
					<input
						aria-label={t("promptSearchPlaceholder")}
						onChange={(event) => setQuery(event.currentTarget.value)}
						placeholder={t("promptSearchPlaceholder")}
						type="search"
						value={query}
					/>
				</div>
			</div>

			{listHold.kind === "failed" ? (
				<ErrorLine text={listHold.error} />
			) : listHold.kind === "loading" ? (
				<RowNote>{t("instructionsFileLoading")}</RowNote>
			) : visible.length > 0 ? (
				<div className={cards.skillGrid} data-hooty-prompt-grid="">
					{visible.map((item) => {
						const sourceOn = switches[item.source];
						const effective = activePaths.has(item.path);
						return (
							<article
								className={cards.tile}
								data-hooty-prompt={item.name}
								data-muted={!effective}
								key={item.path}
							>
								<div className={cards.tileTop}>
									<button className={cards.tileHeadBtn} onClick={() => setDetailPath(item.path)} type="button">
										<span
											className={cards.tileIcon}
											data-tone={item.source === "project" ? "warm" : undefined}
										>
											{item.source === "project" ? <FolderIcon /> : <DraftIcon />}
										</span>
										<span className={cards.tileTitleWrap}>
											<span className={cards.tileTitle} title={`/${item.name}`}>
												/{item.name}
											</span>
											<span className={cards.tagRow}>
												<code className={cards.cmdBadge}>/{item.name}</code>
												<span
													className={cards.tag}
													data-tone={item.source === "project" ? "project" : undefined}
												>
													{item.source === "project" ? t("skillScopeProject") : t("skillScopeUser")}
												</span>
												{!sourceOn ? (
													<span className={cards.tag} data-tone="warn">
														{t("skillSourceOff")}
													</span>
												) : null}
											</span>
										</span>
									</button>
								</div>

								<button className={cards.tileDescBtn} onClick={() => setDetailPath(item.path)} type="button">
									<span className={cards.tileDesc}>
										{item.description || t("promptInvokeDesc", item.name)}
									</span>
								</button>

								<div className={cards.tileFoot}>
									<span className={cards.triggerHint} title={item.path}>
										{t("promptInvokeHint", item.name)}
									</span>
									<button className={cards.detailLink} onClick={() => setDetailPath(item.path)} type="button">
										<span>{t("skillDetail")}</span>
										<ChevronRightIcon />
									</button>
								</div>
							</article>
						);
					})}
				</div>
			) : (
				<div className={cards.emptyBox}>
					<DraftIcon />
					<span>{needle !== "" ? t("promptEmptySearch") : t("promptEmpty")}</span>
					{needle === "" && canWrite && filesApi !== undefined ? (
						<Button
							density="compact"
							hierarchy="secondary"
							iconStart={<AddIcon />}
							onClick={() => setCreating(true)}
						>
							{t("promptNew")}
						</Button>
					) : null}
				</div>
			)}

			{activeTemplate !== undefined && filesApi !== undefined ? (
				<PromptDetailSheet
					canWrite={canWrite}
					filesApi={filesApi}
					item={activeTemplate}
					key={activeTemplate.path}
					onClose={() => setDetailPath(undefined)}
					sourceOn={switches[activeTemplate.source]}
				/>
			) : null}

			{creating && filesApi !== undefined ? (
				<NewPromptSheet
					allowProject={folder !== HOME_FOLDER}
					filesApi={filesApi}
					onClose={() => setCreating(false)}
					onCreated={(path) => {
						setCreating(false);
						setDetailPath(path);
					}}
				/>
			) : null}
		</>
	);
}

/** 底部双列对齐的模板来源开关（直接写入 `TemplatesKind`）。 */
function TemplateSources({
	held,
	switches,
	save,
}: {
	readonly held: Owned;
	readonly switches: TemplatesSwitches;
	readonly save: ((change: Partial<TemplatesSwitches>, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<div className={cards.sourcesBar}>
			<div className={cards.sourcesHead}>
				<RowHeading>{t("promptSourcesTitle")}</RowHeading>
				<span className={cards.sourcesNote}>{t("promptSourcesHint")}</span>
			</div>
			<div className={cards.sourcesGrid}>
				<TemplateSourceCell
					checked={switches.project}
					description=".pi/prompts"
					held={held}
					label={t("skillScopeProject")}
					name="project"
					save={save}
				/>
				<TemplateSourceCell
					checked={switches.user}
					description="~/.config/hooty/prompts"
					held={held}
					label={t("skillScopeUser")}
					name="user"
					save={save}
				/>
			</div>
		</div>
	);
}

function TemplateSourceCell({
	held,
	name,
	label,
	description,
	checked,
	save,
}: {
	readonly held: Owned;
	readonly name: keyof TemplatesSwitches;
	readonly label: string;
	readonly description: string;
	readonly checked: boolean;
	readonly save: ((change: Partial<TemplatesSwitches>, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const action = useAction(held);
	return (
		<div className={cards.sourcesCell}>
			<RowList>
				<SwitchRow
					checked={checked}
					data={{ "data-templates-switch": name }}
					description={description}
					disabled={action.pending}
					label={label}
					onChange={save === undefined ? undefined : (on) => action.run((ctx) => save({ [name]: on }, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</div>
	);
}

function PromptDetailSheet({
	item,
	sourceOn,
	canWrite,
	filesApi,
	onClose,
}: {
	readonly item: Template;
	readonly sourceOn: boolean;
	readonly canWrite: boolean;
	readonly filesApi: HeldPromptFiles;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(filesApi);
	const [preview, setPreview] = useState<
		| { readonly kind: "loading" }
		| { readonly kind: "failed"; readonly error: string }
		| { readonly kind: "ready"; readonly content: string; readonly truncated: boolean }
	>({ kind: "loading" });
	const [confirmDelete, setConfirmDelete] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setPreview({ kind: "loading" });
		void overlap((ctx) => filesApi.plain.readFile({ path: item.path }, ctx)).then((res) => {
			if (cancelled) return;
			if (res.kind === "done")
				setPreview({ kind: "ready", content: res.value.content, truncated: res.value.truncated });
			else setPreview({ kind: "failed", error: res.error });
		});
		return () => {
			cancelled = true;
		};
	}, [filesApi, item.path, overlap]);

	return (
		<>
			<SheetFrame onClose={onClose} title={`/${item.name}`}>
				<div className={cards.dialogBody} data-hooty-prompt-detail="">
					<div className={cards.dialogHead}>
						<span className={cards.dialogIcon} data-tone={item.source === "project" ? "warm" : undefined}>
							{item.source === "project" ? <FolderIcon /> : <DraftIcon />}
						</span>
						<div className={cards.dialogMeta}>
							<div className={cards.tagRow}>
								<code className={cards.cmdBadge}>/{item.name}</code>
								<span className={cards.tag} data-tone={item.source === "project" ? "project" : undefined}>
									{item.source === "project" ? t("skillScopeProject") : t("skillScopeUser")}
								</span>
								{!sourceOn ? (
									<span className={cards.tag} data-tone="warn">
										{t("skillSourceOff")}
									</span>
								) : null}
							</div>
							{item.description === "" ? null : <p className={cards.dialogSummary}>{item.description}</p>}
						</div>
					</div>

					<div className={cards.dialogSection}>
						<span className={cards.sectionLabel}>{t("skillInfoSection")}</span>
						<RowList>
							<ValueRow description={t("promptInvokeDesc", item.name)} label={t("promptInvokeLabel")} />
							{item.argumentHint === undefined || item.argumentHint === "" ? null : (
								<ValueRow label={t("promptArgsLabel")} value={item.argumentHint} />
							)}
							<ValueRow
								description={<code className={cards.dialogPath}>{item.path}</code>}
								label={t("promptFileLabel")}
							/>
						</RowList>
					</div>

					<div className={cards.dialogSection}>
						<div className={cards.promptPreviewBox}>
							<div className={cards.previewHead}>
								<span className={cards.sectionLabel}>{t("promptBodySection")}</span>
								{preview.kind === "ready" ? (
									<CopyButton
										aria-label={t("skillCopy")}
										copiedLabel={t("skillCopied")}
										value={preview.content}
									/>
								) : null}
							</div>
							{preview.kind === "loading" ? (
								<p className={cards.fileContent}>{t("instructionsFileLoading")}</p>
							) : preview.kind === "failed" ? (
								<div style={{ padding: 12 }}>
									<ErrorLine text={preview.error} />
								</div>
							) : (
								<>
									{preview.truncated ? <RowNote>{t("instructionsFileTruncated")}</RowNote> : null}
									<pre className={cards.fileContent}>
										<code>{preview.content}</code>
									</pre>
								</>
							)}
						</div>
					</div>

					<div className={cards.dialogFoot}>
						<div>
							{canWrite ? (
								<Button
									data-hooty-prompt-delete=""
									hierarchy="tertiary"
									iconStart={<DeleteIcon />}
									onClick={() => setConfirmDelete(true)}
									semantic="negative"
								>
									{t("promptDelete")}
								</Button>
							) : (
								<span className={cards.sourcesNote}>{t("skillReadOnlyNote")}</span>
							)}
						</div>
						<Button hierarchy="secondary" onClick={onClose}>
							{t("skillClose")}
						</Button>
					</div>
				</div>
			</SheetFrame>

			{confirmDelete ? (
				<ConfirmSheet
					act={t("promptDelete")}
					onClose={() => setConfirmDelete(false)}
					onConfirm={async (ctx) => {
						await filesApi.plain.deleteTemplate({ path: item.path }, ctx);
						onClose();
					}}
					text={t("promptDeleteText")}
					title={t("promptDeleteTitle", item.name)}
				/>
			) : null}
		</>
	);
}

function NewPromptSheet({
	allowProject,
	filesApi,
	onClose,
	onCreated,
}: {
	readonly allowProject: boolean;
	readonly filesApi: HeldPromptFiles;
	readonly onClose: () => void;
	readonly onCreated: (path: string) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(filesApi);
	const nameId = useId();
	const descId = useId();
	const hintId = useId();
	const bodyId = useId();
	const [rawName, setRawName] = useState("");
	const [scope, setScope] = useState<TemplateSource>("user");
	const [description, setDescription] = useState("");
	const [argumentHint, setArgumentHint] = useState("");
	const [body, setBody] = useState("");

	const name = rawName.trim().replace(/^\/+/, "").toLowerCase();
	const patternOk = /^[a-z0-9][a-z0-9_-]*$/.test(name) && name.length <= 64;
	const conflict = name !== "" && unpickable(name) === "command";
	const ready = patternOk && !conflict && description.trim() !== "" && body.trim() !== "" && !action.pending;

	const submit = async () => {
		if (!ready) return;
		const trimmedHint = argumentHint.trim();
		const res = await action.run((ctx) =>
			filesApi.plain.createTemplate(
				{
					source: scope,
					name,
					description: description.trim(),
					...(trimmedHint === "" ? {} : { argumentHint: trimmedHint }),
					body: body.trim(),
				},
				ctx,
			),
		);
		if (res.kind === "done") onCreated(res.value.path);
	};

	return (
		<SheetFrame onClose={onClose} title={t("promptCreateTitle")}>
			<form
				className={cards.formGrid}
				data-hooty-prompt-create=""
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={nameId}>
						{t("promptCreateName")}
					</label>
					<Input
						id={nameId}
						onValueChange={setRawName}
						placeholder={t("promptCreateNamePlaceholder")}
						value={rawName}
					/>
					{conflict ? (
						<ErrorLine text={t("promptCreateNameConflict", name)} />
					) : (
						<span className={cards.fieldHint}>{t("promptCreateNameHint")}</span>
					)}
				</div>

				<div className={cards.fieldGroup}>
					<span className={cards.fieldLabel}>{t("skillCreateScope")}</span>
					<fieldset aria-label={t("skillCreateScope")} className={cards.scopeTabs}>
						<button
							aria-pressed={scope === "user"}
							data-hooty-scope="user"
							onClick={() => setScope("user")}
							type="button"
						>
							<PersonIcon />
							{t("skillCreateScopeUser")}
						</button>
						<button
							aria-pressed={scope === "project"}
							data-hooty-scope="project"
							disabled={!allowProject}
							onClick={() => setScope("project")}
							type="button"
						>
							<FolderIcon />
							{t("promptScopeProject")}
						</button>
					</fieldset>
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={descId}>
						{t("promptCreateDescription")}
					</label>
					<Input
						id={descId}
						onValueChange={setDescription}
						placeholder={t("promptCreateDescriptionPlaceholder")}
						value={description}
					/>
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={hintId}>
						{t("promptCreateArgHint")}
					</label>
					<Input
						id={hintId}
						onValueChange={setArgumentHint}
						placeholder={t("promptCreateArgHintPlaceholder")}
						value={argumentHint}
					/>
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={bodyId}>
						{t("promptCreateBody")}
					</label>
					<TextArea
						id={bodyId}
						onValueChange={setBody}
						placeholder={t("promptCreateBodyPlaceholder")}
						rows={5}
						value={body}
					/>
				</div>

				<ErrorLine text={action.error} />

				<div className={cards.formActions}>
					<Button hierarchy="secondary" onClick={onClose} type="button">
						{t("skillCancel")}
					</Button>
					<Button disabled={!ready} hierarchy="primary" pending={action.pending} type="submit">
						{t("promptCreateSubmit")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}
