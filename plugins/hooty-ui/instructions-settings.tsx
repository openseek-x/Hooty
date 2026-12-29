// 给 AI 的说明：顶部展示 1→2→3 生效顺序，下方保留实时保存的全局说明、AGENTS.md 开关以及可展开的真实文件内容预览。

import { CopyButton } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	type AgentsFilesId,
	AgentsFilesKind,
	AgentsFilesList,
	type AgentsFilesSwitches,
	applied,
	PromptFiles,
} from "@earendil-works/pi-roam/v1/prompt";
import {
	ChevronRightIcon,
	ErrorLine,
	inEffectOf,
	KeyboardArrowDownIcon,
	RowHeading,
	useAction,
	useHeld,
	useManagedThings,
	useMessages,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { messages } from "./messages.ts";
import { Note } from "./note.tsx";
import { usePromptLocation } from "./prompt-location.ts";
import cards from "./settings-cards.module.css";
import { InEffect } from "./settings-parts.tsx";

const AGENTS_SWITCHES = ["serverGlobal", "machineGlobal", "workingFolder"] as const;
const LOOKED = ["looked"] as const;
const CAN_WRITE = ["canWrite"] as const;

export function InstructionsSection({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	return (
		<div className={cards.pageStack}>
			<div className={cards.orderStrip} data-hooty-instructions-order="">
				<span className={cards.orderTitle}>{t("instructionsOrderTitle")}</span>
				<span className={cards.orderChip}>{t("instructionsStepGlobal")}</span>
				<span aria-hidden="true" className={cards.orderArrow}>
					→
				</span>
				<span className={cards.orderChip}>{t("instructionsStepHome")}</span>
				<span aria-hidden="true" className={cards.orderArrow}>
					→
				</span>
				<span className={cards.orderChip}>{t("instructionsStepFolder")}</span>
			</div>
			<Note hint={t("globalNoteHint")} label={t("instructions")} tip={t("globalNoteTip")} workspace={workspace} />
			<RowHeading>{t("fromFiles")}</RowHeading>
			<div className={cards.agentsSwitchesWrap}>
				<InEffect kind={AgentsFilesKind} workspace={workspace} />
			</div>
			<AgentsFilesPreview workspace={workspace} />
		</div>
	);
}

/** 展示已生效的 AGENTS.md 文件，并支持点击展开读取真实内容。 */
function AgentsFilesPreview({ workspace }: { readonly workspace: WorkspaceId }) {
	const hold = useManagedThings(workspace, { kind: AgentsFilesKind });
	const location = usePromptLocation(workspace);
	if (hold.kind !== "ready" || location.kind !== "at") return null;
	const row = inEffectOf(hold.rows, AgentsFilesKind.name);
	if (row === undefined) return null;
	return (
		<AgentsFilesAtLocation
			folder={location.folder}
			machine={location.machine}
			thing={row.thing as AgentsFilesId}
			workspace={workspace}
		/>
	);
}

function AgentsFilesAtLocation({
	workspace,
	thing,
	machine,
	folder,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: AgentsFilesId;
	readonly machine: MachineId;
	readonly folder: string;
}) {
	const { t } = useMessages(messages);
	const switchesHold = useThing(AgentsFilesKind, workspace, thing, AGENTS_SWITCHES);
	const listHold = useHeld(AgentsFilesList, { workspace, machine, folder }, LOOKED);
	const filesHold = useHeld(PromptFiles, { workspace, machine, folder }, CAN_WRITE);
	if (switchesHold.kind !== "ready" || listHold.kind !== "ready" || filesHold.kind !== "ready") return null;
	const { looked } = listHold.held.data;
	if (looked.kind !== "found") return null;
	const paths = applied(looked.files, switchesHold.held.data as AgentsFilesSwitches);
	if (paths.length === 0) return null;
	return (
		<div className={cards.dialogSection} data-hooty-agents-preview="">
			<RowHeading>{t("instructionsFilesPreview")}</RowHeading>
			<div className={cards.agentsPreviewList}>
				{paths.map((path) => (
					<AgentsFileCard filesApi={filesHold.held} key={path} path={path} />
				))}
			</div>
		</div>
	);
}

type HeldPromptFiles = Extract<
	ReturnType<typeof useHeld<typeof PromptFiles, typeof CAN_WRITE>>,
	{ readonly kind: "ready" }
>["held"];

function AgentsFileCard({ path, filesApi }: { readonly path: string; readonly filesApi: HeldPromptFiles }) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(filesApi);
	const [open, setOpen] = useState(false);
	const [state, setState] = useState<
		| { readonly kind: "idle" }
		| { readonly kind: "loading" }
		| { readonly kind: "failed"; readonly error: string }
		| { readonly kind: "ready"; readonly content: string; readonly truncated: boolean }
	>({ kind: "idle" });

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		setState({ kind: "loading" });
		void overlap((ctx) => filesApi.plain.readFile({ path }, ctx)).then((res) => {
			if (cancelled) return;
			if (res.kind === "done")
				setState({ kind: "ready", content: res.value.content, truncated: res.value.truncated });
			else setState({ kind: "failed", error: res.error });
		});
		return () => {
			cancelled = true;
		};
	}, [open, path, filesApi, overlap]);

	return (
		<div className={cards.agentsCard}>
			<button
				aria-expanded={open}
				className={cards.agentsCardHead}
				onClick={() => setOpen((value) => !value)}
				type="button"
			>
				<code className={cards.agentsCardPath} title={path}>
					{path}
				</code>
				<span className={cards.detailLink}>
					<span>{open ? t("instructionsCollapse") : t("instructionsExpand")}</span>
					{open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
				</span>
			</button>
			{open ? (
				<div className={cards.agentsCardBody}>
					{state.kind === "loading" ? (
						<p className={cards.fileContent}>{t("instructionsFileLoading")}</p>
					) : state.kind === "failed" ? (
						<div style={{ padding: 12 }}>
							<ErrorLine text={state.error} />
						</div>
					) : state.kind === "ready" ? (
						<>
							{state.truncated ? (
								<div className={cards.previewHead}>
									<span className={cards.sourcesNote}>{t("instructionsFileTruncated")}</span>
									<CopyButton
										aria-label={t("skillCopy")}
										copiedLabel={t("skillCopied")}
										value={state.content}
									/>
								</div>
							) : (
								<div className={cards.agentsCardCopy}>
									<CopyButton
										aria-label={t("skillCopy")}
										copiedLabel={t("skillCopied")}
										value={state.content}
									/>
								</div>
							)}
							<pre className={cards.fileContent}>
								<code>{state.content === "" ? t("instructionsFileEmpty") : state.content}</code>
							</pre>
						</>
					) : null}
				</div>
			) : null}
		</div>
	);
}
