// 技能设置页：三列等高卡片网格、新建单 SKILL.md 技能、双栏真实目录树详情弹窗、底部双列来源开关。

import { Button, CopyButton, Input, TextArea } from "@earendil-works/elanor-react";
import {
	type Context,
	lastName,
	type MessagesOf,
	parentPath,
	pathBelow,
	type Translator,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	HOME_FOLDER,
	isMentionable,
	offered,
	PromptFiles,
	type PromptSkillFile,
	type Skill,
	type SkillSource,
	type SkillsId,
	SkillsKind,
	SkillsList,
	type SkillsSwitches,
} from "@earendil-works/pi-roam/v1/prompt";
import {
	AddIcon,
	BuildIcon,
	ChevronRightIcon,
	ConfirmSheet,
	DeleteIcon,
	DescriptionIcon,
	DraftIcon,
	ErrorLine,
	FolderIcon,
	FolderOpenIcon,
	inEffectOf,
	KeyboardArrowDownIcon,
	type Owned,
	PersonIcon,
	RowHeading,
	RowList,
	RowNote,
	SearchIcon,
	SheetFrame,
	SwitchRow,
	TerminalIcon,
	TextRow,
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

type SkillTreeNode =
	| { readonly kind: "dir"; readonly name: string; readonly key: string; readonly children: SkillTreeNode[] }
	| { readonly kind: "file"; readonly name: string; readonly key: string; readonly file: PromptSkillFile };

/** 根据技能根目录与文件完整路径构建真实层级目录树（用 `pathBelow` 解析跨平台路径）。 */
function buildSkillTree(rootDir: string, files: readonly PromptSkillFile[]): SkillTreeNode[] {
	type MutableDir = {
		readonly kind: "dir";
		readonly name: string;
		readonly key: string;
		readonly dirs: Map<string, MutableDir>;
		readonly files: Extract<SkillTreeNode, { readonly kind: "file" }>[];
	};
	const root: MutableDir = { kind: "dir", name: "", key: "", dirs: new Map(), files: [] };
	for (const file of files) {
		const segments = pathBelow(rootDir, file.fullPath);
		const parts = segments && segments.length > 0 ? segments : [lastName(file.fullPath) || file.relativePath];
		let cursor = root;
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i]!;
			const key = parts.slice(0, i + 1).join("\u0000");
			if (i === parts.length - 1) {
				cursor.files.push({ kind: "file", name: part, key, file });
			} else {
				let next = cursor.dirs.get(part);
				if (next === undefined) {
					next = { kind: "dir", name: part, key, dirs: new Map(), files: [] };
					cursor.dirs.set(part, next);
				}
				cursor = next;
			}
		}
	}
	const toNodes = (dir: MutableDir, isRoot: boolean): SkillTreeNode[] => {
		const fileNodes = [...dir.files].sort((a, b) => {
			if (isRoot && a.file.kind === "doc" && b.file.kind !== "doc") return -1;
			if (isRoot && b.file.kind === "doc" && a.file.kind !== "doc") return 1;
			return a.name.localeCompare(b.name);
		});
		const dirNodes: SkillTreeNode[] = [...dir.dirs.values()]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((sub) => ({ kind: "dir", name: sub.name, key: sub.key, children: toNodes(sub, false) }));
		// 根目录把 SKILL.md 放在最前，方便一眼看到入口文档。
		return isRoot ? [...fileNodes, ...dirNodes] : [...dirNodes, ...fileNodes];
	};
	return toNodes(root, true);
}

/** 技能设置主区域：无生效配置时回退到上游添加流程。 */
export function SkillsSection({ workspace }: { readonly workspace: WorkspaceId }) {
	const hold = useManagedThings(workspace, { kind: SkillsKind });
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const row = inEffectOf(hold.rows, SkillsKind.name);
	if (row === undefined) return <InEffect kind={SkillsKind} workspace={workspace} />;
	return <SkillsLoaded readOnly={row.from !== null} thing={row.thing as SkillsId} workspace={workspace} />;
}

function SkillsLoaded({
	workspace,
	thing,
	readOnly,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: SkillsId;
	readonly readOnly: boolean;
}) {
	const hold = useThing(SkillsKind, workspace, thing, SWITCH_FIELDS);
	const location = usePromptLocation(workspace);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const switches = hold.held.data;
	const save = readOnly ? undefined : hold.held.can.edit?.set;
	return (
		<div className={cards.pageStack} data-hooty-skills="">
			{location.kind === "at" ? (
				<SkillsAtLocation
					folder={location.folder}
					machine={location.machine}
					switches={switches}
					workspace={workspace}
				/>
			) : location.kind === "failed" ? (
				<ErrorLine text={location.error} />
			) : null}
			<SkillSources held={hold.held} save={save} switches={switches} />
		</div>
	);
}

function SkillsAtLocation({
	workspace,
	machine,
	folder,
	switches,
}: {
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly folder: string;
	readonly switches: SkillsSwitches;
}) {
	const { t } = useMessages(messages);
	const listHold = useHeld(SkillsList, { workspace, machine, folder }, LOOKED);
	const filesHold = useHeld(PromptFiles, { workspace, machine, folder }, CAN_WRITE);
	const [scope, setScope] = useState<ScopeFilter>("all");
	const [query, setQuery] = useState("");
	const [detailPath, setDetailPath] = useState<string>();
	const [creating, setCreating] = useState(false);

	const canWrite = filesHold.kind === "ready" && filesHold.held.data.canWrite;
	const filesApi = filesHold.kind === "ready" ? filesHold.held : undefined;
	const looked = listHold.kind === "ready" ? listHold.held.data.looked : undefined;

	const { allSkills, activePaths, skipped } = useMemo(() => {
		if (looked?.kind !== "found")
			return {
				allSkills: [] as readonly Skill[],
				activePaths: new Set<string>(),
				skipped: [] as readonly { readonly path: string; readonly source: SkillSource }[],
			};
		const { offered: activeOffered } = offered(looked.skills, switches);
		const active = new Set(activeOffered.filter(({ name }) => isMentionable(name)).map(({ path }) => path));
		const mentionable = looked.skills.filter(({ name }) => isMentionable(name));
		return {
			allSkills: mentionable,
			activePaths: active,
			skipped: looked.skipped.filter((item) => switches[item.source]),
		};
	}, [looked, switches]);

	const needle = query.trim().toLowerCase();
	const visible = useMemo(
		() =>
			allSkills.filter((skill) => {
				if (scope !== "all" && skill.source !== scope) return false;
				if (needle === "") return true;
				return (
					skill.name.toLowerCase().includes(needle) ||
					skill.description.toLowerCase().includes(needle) ||
					skill.path.toLowerCase().includes(needle)
				);
			}),
		[allSkills, scope, needle],
	);

	const projectCount = allSkills.filter((item) => item.source === "project").length;
	const userCount = allSkills.filter((item) => item.source === "user").length;
	const activeSkill = detailPath === undefined ? undefined : allSkills.find((item) => item.path === detailPath);

	return (
		<>
			<div className={cards.heroBar}>
				<p className={cards.heroCopy}>{t("skillsSummary", activePaths.size)}</p>
				{canWrite && filesApi !== undefined ? (
					<Button
						data-hooty-skill-new=""
						density="compact"
						hierarchy="secondary"
						iconStart={<AddIcon />}
						onClick={() => setCreating(true)}
					>
						{t("skillNew")}
					</Button>
				) : null}
			</div>

			<div className={cards.toolbar}>
				<fieldset aria-label={t("skills")} className={cards.segments}>
					{(
						[
							["all", t("skillFilterAll", allSkills.length)],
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
						aria-label={t("skillSearchPlaceholder")}
						onChange={(event) => setQuery(event.currentTarget.value)}
						placeholder={t("skillSearchPlaceholder")}
						type="search"
						value={query}
					/>
				</div>
			</div>

			{listHold.kind === "failed" ? (
				<ErrorLine text={listHold.error} />
			) : listHold.kind === "loading" ? (
				<RowNote>{t("skillFilesLoading")}</RowNote>
			) : visible.length > 0 ? (
				<div className={cards.skillGrid} data-hooty-skill-grid="">
					{visible.map((skill) => {
						const sourceOn = switches[skill.source];
						const effective = activePaths.has(skill.path);
						return (
							<article
								className={cards.tile}
								data-hooty-skill={skill.name}
								data-muted={!effective}
								key={skill.path}
							>
								<div className={cards.tileTop}>
									<button
										className={cards.tileHeadBtn}
										onClick={() => setDetailPath(skill.path)}
										type="button"
									>
										<span
											className={cards.tileIcon}
											data-tone={skill.source === "project" ? "warm" : undefined}
										>
											{skill.source === "project" ? <FolderIcon /> : <BuildIcon />}
										</span>
										<span className={cards.tileTitleWrap}>
											<span className={cards.tileTitle} title={skill.name}>
												{skill.name}
											</span>
											<span className={cards.tagRow}>
												<span
													className={cards.tag}
													data-tone={skill.source === "project" ? "project" : undefined}
												>
													{skill.source === "project" ? t("skillScopeProject") : t("skillScopeUser")}
												</span>
												{skill.hasScripts ? (
													<span className={cards.tag} data-tone="script">
														<TerminalIcon />
														{t("skillHasScripts")}
													</span>
												) : null}
												{skill.disableModelInvocation ? (
													<span className={cards.tag}>{t("skillMentionOnlyBadge")}</span>
												) : null}
												{!sourceOn ? (
													<span className={cards.tag} data-tone="warn">
														{t("skillSourceOff")}
													</span>
												) : null}
											</span>
										</span>
									</button>
								</div>

								<button className={cards.tileDescBtn} onClick={() => setDetailPath(skill.path)} type="button">
									<span className={cards.tileDesc}>{skill.description}</span>
								</button>

								<div className={cards.tileFoot}>
									<span className={cards.triggerHint} title={`@${skill.name}`}>
										@{skill.name}
									</span>
									<button className={cards.detailLink} onClick={() => setDetailPath(skill.path)} type="button">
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
					<BuildIcon />
					<span>{needle !== "" ? t("skillEmptySearch") : t("skillEmpty")}</span>
					{needle === "" && canWrite && filesApi !== undefined ? (
						<Button
							density="compact"
							hierarchy="secondary"
							iconStart={<AddIcon />}
							onClick={() => setCreating(true)}
						>
							{t("skillNew")}
						</Button>
					) : null}
				</div>
			)}

			{skipped.length > 0 ? (
				<div className={cards.dialogSection}>
					<RowHeading>{t("skillSkippedTitle", skipped.length)}</RowHeading>
					<RowList>
						{skipped.map((item) => (
							<TextRow
								empty=""
								key={item.path}
								text={`${item.source === "project" ? t("skillScopeProject") : t("skillScopeUser")} · ${item.path}`}
								whole
							/>
						))}
					</RowList>
				</div>
			) : null}

			{activeSkill !== undefined && filesApi !== undefined ? (
				<SkillDetailSheet
					canWrite={canWrite}
					filesApi={filesApi}
					key={activeSkill.path}
					onClose={() => setDetailPath(undefined)}
					skill={activeSkill}
					sourceOn={switches[activeSkill.source]}
				/>
			) : null}

			{creating && filesApi !== undefined ? (
				<NewSkillSheet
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

/** 底部双列对齐的技能来源开关（直接写入 `SkillsKind`）。 */
function SkillSources({
	held,
	switches,
	save,
}: {
	readonly held: Owned;
	readonly switches: SkillsSwitches;
	readonly save: ((change: Partial<SkillsSwitches>, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<div className={cards.sourcesBar}>
			<div className={cards.sourcesHead}>
				<RowHeading>{t("skillSourcesTitle")}</RowHeading>
				<span className={cards.sourcesNote}>{t("skillSourcesHint")}</span>
			</div>
			<div className={cards.sourcesGrid}>
				<SkillSourceCell
					checked={switches.project}
					description=".pi/skills"
					held={held}
					label={t("skillScopeProject")}
					name="project"
					save={save}
				/>
				<SkillSourceCell
					checked={switches.user}
					description="~/.config/hooty/skills"
					held={held}
					label={t("skillScopeUser")}
					name="user"
					save={save}
				/>
			</div>
		</div>
	);
}

function SkillSourceCell({
	held,
	name,
	label,
	description,
	checked,
	save,
}: {
	readonly held: Owned;
	readonly name: keyof SkillsSwitches;
	readonly label: string;
	readonly description: string;
	readonly checked: boolean;
	readonly save: ((change: Partial<SkillsSwitches>, ctx: Context) => Promise<unknown>) | undefined;
}) {
	const action = useAction(held);
	return (
		<div className={cards.sourcesCell}>
			<RowList>
				<SwitchRow
					checked={checked}
					data={{ "data-skills-switch": name }}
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

type HeldPromptFiles = Extract<
	ReturnType<typeof useHeld<typeof PromptFiles, typeof CAN_WRITE>>,
	{ readonly kind: "ready" }
>["held"];

/** 技能详情宽弹窗：左侧真实折叠目录树，右侧按需读取真实文件内容。 */
function SkillDetailSheet({
	skill,
	sourceOn,
	canWrite,
	filesApi,
	onClose,
}: {
	readonly skill: Skill;
	readonly sourceOn: boolean;
	readonly canWrite: boolean;
	readonly filesApi: HeldPromptFiles;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(filesApi);
	const [listing, setListing] = useState<
		| { readonly kind: "loading" }
		| { readonly kind: "failed"; readonly error: string }
		| { readonly kind: "ready"; readonly rootDir: string; readonly files: readonly PromptSkillFile[] }
	>({ kind: "loading" });
	const [selectedFullPath, setSelectedFullPath] = useState<string>(skill.path);
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	const [preview, setPreview] = useState<
		| { readonly kind: "loading" }
		| { readonly kind: "failed"; readonly error: string }
		| { readonly kind: "ready"; readonly content: string; readonly truncated: boolean }
	>({ kind: "loading" });
	const [confirmDelete, setConfirmDelete] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setListing({ kind: "loading" });
		void overlap((ctx) => filesApi.plain.listSkillFiles({ skillPath: skill.path }, ctx)).then((res) => {
			if (cancelled) return;
			if (res.kind === "done") {
				setListing({ kind: "ready", rootDir: res.value.rootDir, files: res.value.files });
				if (res.value.files.length > 0 && !res.value.files.some((f) => f.fullPath === skill.path)) {
					setSelectedFullPath(res.value.files[0]!.fullPath);
				}
			} else {
				setListing({ kind: "failed", error: res.error });
			}
		});
		return () => {
			cancelled = true;
		};
	}, [filesApi, skill.path, overlap]);

	useEffect(() => {
		let cancelled = false;
		setPreview({ kind: "loading" });
		void overlap((ctx) => filesApi.plain.readFile({ path: selectedFullPath }, ctx)).then((res) => {
			if (cancelled) return;
			if (res.kind === "done")
				setPreview({ kind: "ready", content: res.value.content, truncated: res.value.truncated });
			else setPreview({ kind: "failed", error: res.error });
		});
		return () => {
			cancelled = true;
		};
	}, [filesApi, selectedFullPath, overlap]);

	const files = listing.kind === "ready" ? listing.files : [];
	const rootDir = listing.kind === "ready" ? listing.rootDir : (parentPath(skill.path) ?? skill.path);
	const folderLabel = lastName(rootDir) || skill.name;
	const tree = useMemo(() => buildSkillTree(rootDir, files), [rootDir, files]);
	const activeFile = files.find((item) => item.fullPath === selectedFullPath) ?? files[0];
	const scriptCount = files.filter((item) => item.kind === "script").length;

	return (
		<>
			<SheetFrame onClose={onClose} title={skill.name}>
				<div className={cards.dialogBody} data-hooty-skill-detail="" data-hooty-wide-sheet="">
					<div className={cards.dialogHead}>
						<span className={cards.dialogIcon} data-tone={skill.source === "project" ? "warm" : undefined}>
							{skill.source === "project" ? <FolderIcon /> : <BuildIcon />}
						</span>
						<div className={cards.dialogMeta}>
							<div className={cards.tagRow}>
								<span className={cards.tag} data-tone={skill.source === "project" ? "project" : undefined}>
									{skill.source === "project" ? t("skillScopeProject") : t("skillScopeUser")}
								</span>
								{!sourceOn ? (
									<span className={cards.tag} data-tone="warn">
										{t("skillSourceOff")}
									</span>
								) : null}
								{scriptCount > 0 || skill.hasScripts ? (
									<span className={cards.tag} data-tone="script">
										<TerminalIcon />
										{t("skillHasScripts")}
									</span>
								) : null}
							</div>
							<p className={cards.dialogSummary}>{skill.description}</p>
						</div>
					</div>

					<div className={cards.dialogSection}>
						<span className={cards.sectionLabel}>{t("skillInfoSection")}</span>
						<RowList>
							<ValueRow
								description={skill.disableModelInvocation ? t("skillTriggerMention") : t("skillTriggerAuto")}
								label={t("skillTriggerLabel")}
								value={`@${skill.name}`}
							/>
							<ValueRow
								description={<code className={cards.dialogPath}>{rootDir}</code>}
								label={t("skillDirLabel")}
								value={listing.kind === "ready" ? String(files.length) : undefined}
							/>
						</RowList>
					</div>

					<div className={cards.dialogSection}>
						<span className={cards.sectionLabel}>{t("skillFilesSection", files.length)}</span>
						{listing.kind === "failed" ? (
							<ErrorLine text={listing.error} />
						) : listing.kind === "loading" ? (
							<RowNote>{t("skillFilesLoading")}</RowNote>
						) : (
							<div className={cards.explorer}>
								<nav aria-label={t("skillFilesSection", files.length)} className={cards.treePane}>
									<div className={cards.treeRootHead} title={rootDir}>
										<FolderOpenIcon />
										<span>{folderLabel}/</span>
									</div>
									<div className={cards.treeRootBody}>
										<SkillTreeNodes
											collapsed={collapsed}
											nodes={tree}
											onSelectFile={setSelectedFullPath}
											onToggleDir={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
											selectedFullPath={selectedFullPath}
										/>
									</div>
								</nav>

								<div className={cards.previewPane}>
									<div className={cards.previewHead}>
										<div className={cards.previewTitle}>
											<code className={cards.previewPath}>
												{activeFile?.relativePath ?? lastName(selectedFullPath)}
											</code>
											{activeFile !== undefined ? (
												<span
													className={cards.tag}
													data-tone={activeFile.kind === "script" ? "script" : undefined}
												>
													{fileKindLabel(activeFile, t)}
												</span>
											) : null}
										</div>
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
											<pre
												className={cards.fileContent}
												data-code={
													activeFile?.kind === "script" || activeFile?.relativePath.endsWith(".json")
														? "true"
														: undefined
												}
											>
												<code>{preview.content}</code>
											</pre>
										</>
									)}
								</div>
							</div>
						)}
					</div>

					<div className={cards.dialogFoot}>
						<div>
							{canWrite ? (
								<Button
									data-hooty-skill-delete=""
									hierarchy="tertiary"
									iconStart={<DeleteIcon />}
									onClick={() => setConfirmDelete(true)}
									semantic="negative"
								>
									{t("skillDelete")}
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
					act={t("skillDelete")}
					onClose={() => setConfirmDelete(false)}
					onConfirm={async (ctx) => {
						await filesApi.plain.deleteSkill({ path: skill.path }, ctx);
						onClose();
					}}
					text={t("skillDeleteText")}
					title={t("skillDeleteTitle", skill.name)}
				/>
			) : null}
		</>
	);
}

function SkillTreeNodes({
	nodes,
	selectedFullPath,
	collapsed,
	onToggleDir,
	onSelectFile,
}: {
	readonly nodes: readonly SkillTreeNode[];
	readonly selectedFullPath: string;
	readonly collapsed: Readonly<Record<string, boolean>>;
	readonly onToggleDir: (key: string) => void;
	readonly onSelectFile: (fullPath: string) => void;
}) {
	return (
		<ul className={cards.treeList}>
			{nodes.map((node) => {
				if (node.kind === "dir") {
					const isCollapsed = collapsed[node.key] === true;
					return (
						<li className={cards.treeItem} key={`dir:${node.key}`}>
							<button
								aria-expanded={!isCollapsed}
								className={cards.treeFolder}
								onClick={() => onToggleDir(node.key)}
								type="button"
							>
								<span className={cards.treeCaret}>
									{isCollapsed ? <ChevronRightIcon /> : <KeyboardArrowDownIcon />}
								</span>
								<span className={cards.treeFolderIcon}>
									{isCollapsed ? <FolderIcon /> : <FolderOpenIcon />}
								</span>
								<span className={cards.treeName}>{node.name}/</span>
							</button>
							{isCollapsed ? null : (
								<div className={cards.treeBranch}>
									<SkillTreeNodes
										collapsed={collapsed}
										nodes={node.children}
										onSelectFile={onSelectFile}
										onToggleDir={onToggleDir}
										selectedFullPath={selectedFullPath}
									/>
								</div>
							)}
						</li>
					);
				}
				const selected = node.file.fullPath === selectedFullPath;
				return (
					<li className={cards.treeItem} key={`file:${node.key}`}>
						<button
							aria-current={selected ? "true" : undefined}
							className={cards.treeFile}
							data-kind={node.file.kind}
							onClick={() => onSelectFile(node.file.fullPath)}
							title={node.file.relativePath}
							type="button"
						>
							<span className={cards.treeFileIcon}>
								{node.file.kind === "script" ? (
									<TerminalIcon />
								) : node.file.kind === "reference" ? (
									<DraftIcon />
								) : (
									<DescriptionIcon />
								)}
							</span>
							<span className={cards.treeName}>{node.name}</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}

/** 新建技能弹窗：创建单个 `SKILL.md` 文件。 */
function NewSkillSheet({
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
	const slugId = useId();
	const descId = useId();
	const bodyId = useId();
	const [name, setName] = useState("");
	const [slugDraft, setSlugDraft] = useState<string>();
	const [scope, setScope] = useState<SkillSource>("user");
	const [description, setDescription] = useState("");
	const [body, setBody] = useState("");

	const derivedSlug = slugify(name);
	const slug = (slugDraft ?? derivedSlug).trim().toLowerCase();
	const slugValid = /^[a-z0-9][a-z0-9-]*$/.test(slug) && slug.length <= 64;
	const ready = name.trim() !== "" && description.trim() !== "" && slugValid && !action.pending;

	const submit = async () => {
		if (!ready) return;
		const res = await action.run((ctx) =>
			filesApi.plain.createSkill(
				{
					source: scope,
					slug,
					name: name.trim(),
					description: description.trim(),
					body: body.trim() || description.trim(),
				},
				ctx,
			),
		);
		if (res.kind === "done") onCreated(res.value.path);
	};

	return (
		<SheetFrame onClose={onClose} title={t("skillCreateTitle")}>
			<form
				className={cards.formGrid}
				data-hooty-skill-create=""
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={nameId}>
						{t("skillCreateName")}
					</label>
					<Input id={nameId} onValueChange={setName} placeholder={t("skillCreateNamePlaceholder")} value={name} />
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={slugId}>
						{t("skillCreateSlug")}
					</label>
					<Input
						id={slugId}
						onValueChange={setSlugDraft}
						placeholder="weekly-report"
						value={slugDraft ?? derivedSlug}
					/>
					<span className={cards.fieldHint}>{t("skillCreateSlugHint")}</span>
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
							{t("skillCreateScopeProject")}
						</button>
					</fieldset>
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={descId}>
						{t("skillCreateDescription")}
					</label>
					<Input
						id={descId}
						onValueChange={setDescription}
						placeholder={t("skillCreateDescriptionPlaceholder")}
						value={description}
					/>
				</div>

				<div className={cards.fieldGroup}>
					<label className={cards.fieldLabel} htmlFor={bodyId}>
						{t("skillCreateBody")}
					</label>
					<TextArea
						id={bodyId}
						onValueChange={setBody}
						placeholder={t("skillCreateBodyPlaceholder")}
						rows={5}
						value={body}
					/>
				</div>

				<RowNote>{t("skillCreateSingleFileNote")}</RowNote>
				<ErrorLine text={action.error} />

				<div className={cards.formActions}>
					<Button hierarchy="secondary" onClick={onClose} type="button">
						{t("skillCancel")}
					</Button>
					<Button disabled={!ready} hierarchy="primary" pending={action.pending} type="submit">
						{t("skillCreateSubmit")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}

function slugify(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

type Words = Translator<(typeof messages)["namespace"], MessagesOf<typeof messages>>;

function fileKindLabel(file: PromptSkillFile, t: Words): string {
	if (file.kind === "script") return file.runtime ? `${t("skillFileScript")} · ${file.runtime}` : t("skillFileScript");
	if (file.kind === "reference") return t("skillFileRef");
	return t("skillFileDoc");
}
