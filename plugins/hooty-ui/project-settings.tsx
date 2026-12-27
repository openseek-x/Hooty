// 项目设置：先列出所有项目，点进去只有项目自己的几样。其余都用全局的，不在这里重复列出来。
// 以前单独改过的才多出一组，可以一键恢复成全局的。

import { Button } from "@earendil-works/elanor-react";
import { type KindName, type ManagedRow, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	ChevronRightIcon,
	ChoiceRow,
	ConfirmSheet,
	ErrorLine,
	InputRow,
	ManageDialog,
	NotAvailable,
	RowHeading,
	RowList,
	RowNote,
	useAction,
	useKindGrouping,
	useKindIcon,
	useLinks,
	useManagedThings,
	useMe,
	useMessages,
	useNames,
	usePeople,
	useRegistry,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { isConfiguration, ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import type { PreferenceSectionProps } from "@earendil-works/pi-roam/v1/web/preferences";
import { useMemo, useState } from "react";
import { messages } from "./messages.ts";
import { Note } from "./note.tsx";
import styles from "./settings.module.css";
import { Back, InEffect, InPlace, Things } from "./settings-parts.tsx";
import { useSharing } from "./share.tsx";

export function Projects({ piece, onPiece }: PreferenceSectionProps) {
	const [project, ...inner] = piece;
	if (project === undefined) return <All onOpen={(chosen) => onPiece([chosen], "replace")} />;
	return <One inner={inner} key={project} onPiece={onPiece} project={project as WorkspaceId} />;
}

/** 所有项目，一个一行。 */
function All({ onOpen }: { readonly onOpen: (project: WorkspaceId) => void }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const Icon = useKindIcon()(Project.name);
	const hold = useWorkspace(PI_WORKSPACE, CHILDREN);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <NotAvailable />;
	const rows = hold.held.data.children.rows
		.filter((row) => row.kind === Project.name && row.presence.kind === "present")
		.map((row) => ({ id: row.workspace, name: names.place(row.kind, row.name) }))
		.sort((a, b) => a.name.localeCompare(b.name));
	if (rows.length === 0) return <RowNote>{t("noProjects")}</RowNote>;
	return (
		<>
			<RowList data={{ "data-hooty-projects": "" }}>
				{rows.map(({ id, name }) => (
					<ChoiceRow
						data={{ "data-hooty-project": id }}
						end={<ChevronRightIcon />}
						Icon={Icon}
						key={id}
						name={name}
						onChoose={() => onOpen(id)}
					/>
				))}
			</RowList>
			<RowNote>{t("projectsTip")}</RowNote>
		</>
	);
}

/** 一个项目自己的设置。 */
function One({
	project,
	inner,
	onPiece,
}: {
	readonly project: WorkspaceId;
	readonly inner: readonly string[];
	readonly onPiece: PreferenceSectionProps["onPiece"];
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const at = useMemo(() => [project], [project]);
	const hold = useWorkspace(project, INFO);
	if (hold.kind === "loading") return null;
	const info = hold.kind === "ready" ? hold.held.data.info : undefined;
	const back = <Back label={t("allProjects")} onBack={() => onPiece([], "replace")} />;
	if (hold.kind !== "ready" || info?.present !== true)
		return (
			<>
				{back}
				{hold.kind === "failed" ? <ErrorLine text={hold.error} /> : <NotAvailable />}
			</>
		);
	const name = names.place(info.kind, info.name);
	return (
		<InPlace at={at} back={name} onPiece={onPiece} piece={inner} workspace={project}>
			<div data-hooty-project-settings={project}>
				{back}
				<Basics name={name} project={project} />
				<RowHeading>{t("projectNote")}</RowHeading>
				<Note hint={t("projectNoteHint")} label={t("projectNote")} tip={t("projectNoteTip")} workspace={project} />
				<RowHeading>{names.kind(SessionDefaultsKind.name)}</RowHeading>
				<InEffect kind={SessionDefaultsKind} workspace={project} />
				<RowNote>{t("modelStays")}</RowNote>
				<RowHeading>{t("ownTools")}</RowHeading>
				<Things add={t("addOwnTool")} kind={McpServerKind} workspace={project} />
				<Changed inherits={info.showsThings} project={project} />
			</div>
		</InPlace>
	);
}

/** 名称和谁能看。 */
function Basics({ project, name }: { readonly project: WorkspaceId; readonly name: string }) {
	const { t } = useMessages(messages);
	const hold = useWorkspace(project, INFO);
	const rename = hold.kind === "ready" ? hold.held.can.rename : undefined;
	const action = useAction(rename);
	const [draft, setDraft] = useState<string>();
	const canShare = useSharing();
	const [sharing, setSharing] = useState(false);
	const me = useMe();
	const reader = me?.kind === "person" ? me.person : undefined;
	const people = usePeople(project);
	const others =
		people.kind === "ready"
			? people.rows.filter(({ party }) => party.kind !== "person" || party.person !== reader).length
			: undefined;
	const commit = () => {
		if (rename === undefined || draft === undefined || action.pending) return;
		const next = draft.trim();
		// 清空了就还原，不存空名字。
		if (next === "" || next === name) return setDraft(undefined);
		void action
			.run((ctx) => rename.setName({ name: next }, ctx))
			.then((result) => {
				if (result.kind === "done") setDraft((current) => (current === draft ? undefined : current));
			});
	};
	return (
		<>
			<fieldset
				className={styles.basics}
				aria-label={t("name")}
				onBlur={commit}
				onKeyDownCapture={(event) => {
					// 输入法还没选完字时，回车是在选字，不是保存。
					if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
						event.stopPropagation();
				}}
			>
				<RowList>
					{rename === undefined ? (
						<ValueRow label={t("name")} value={name} />
					) : (
						<InputRow
							data={{ "data-hooty-project-name": "" }}
							label={t("name")}
							onChange={setDraft}
							onSubmit={commit}
							value={draft ?? name}
						/>
					)}
					{canShare ? (
						<ValueRow
							data={{ "data-hooty-project-share": "" }}
							label={t("whoSees")}
							onChoose={() => setSharing(true)}
							value={others === undefined ? undefined : others === 0 ? t("onlyYou") : t("youAnd", others)}
						/>
					) : null}
				</RowList>
			</fieldset>
			<ErrorLine text={action.error} />
			{canShare && sharing ? <ManageDialog onClose={() => setSharing(false)} workspace={project} /> : null}
		</>
	);
}

/** 上面已经单独画出来的，不算进“单独改过的”。 */
const DRAWN: ReadonlySet<KindName> = new Set([SessionDefaultsKind.name, InstructionsKind.name, McpServerKind.name]);

/** 这个项目以前单独改过的设置：自己的一份、停用了的、整个不用全局的。没有就什么也不画。 */
function Changed({ project, inherits }: { readonly project: WorkspaceId; readonly inherits: boolean }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const icon = useKindIcon();
	const links = useLinks();
	const grouping = useKindGrouping();
	const pages = useRegistry(ThingPages);
	const hold = useManagedThings(project);
	const place = useWorkspace(project, INFO);
	const can = place.kind === "ready" ? place.held.can : undefined;
	const action = useAction(place.kind === "ready" ? place.held : undefined);
	const [restoring, setRestoring] = useState<ManagedRow>();
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready" || grouping === undefined || pages === undefined) return null;
	const own = hold.rows.filter(
		(row) => row.from === null && !DRAWN.has(row.kind) && isConfiguration(pages.get(row.kind)?.value),
	);
	const off = hold.rows.filter((row) => row.from !== null && row.hidden);
	if (own.length === 0 && off.length === 0 && inherits) return null;
	const nameOf = (row: ManagedRow) => names.thing(row.kind, row.name);
	const restore = (run: () => void) => (
		<Button data-hooty-restore="" density="compact" disabled={action.pending} hierarchy="secondary" onClick={run}>
			{t("useGlobal")}
		</Button>
	);
	return (
		<>
			<RowHeading>{t("changed")}</RowHeading>
			<RowList data={{ "data-hooty-changed": "" }}>
				{inherits ? null : (
					<ValueRow
						control={
							can?.hide === undefined
								? undefined
								: restore(() => void action.run((ctx) => can.hide?.setShowsThings({ shown: true }, ctx)))
						}
						label={t("noGlobal")}
					/>
				)}
				{own.map((row) => {
					const open = () => links.open({ kind: "thing", workspace: project, thing: row.thing }, SETTINGS);
					// 全局也有一份的才谈得上“恢复”；项目自己加的，点进去看或者删。
					const restores =
						grouping.override(row.kind) &&
						can?.move !== undefined &&
						!row.fixed &&
						row.kept === null &&
						row.places;
					return restores ? (
						<ValueRow
							control={
								<span className={styles.actions}>
									<Button density="compact" hierarchy="tertiary" onClick={open}>
										{t("edit")}
									</Button>
									{restore(() => setRestoring(row))}
								</span>
							}
							Icon={icon(row.kind)}
							key={row.thing}
							label={nameOf(row)}
						/>
					) : (
						<ChoiceRow
							end={<ChevronRightIcon />}
							Icon={icon(row.kind)}
							key={row.thing}
							name={nameOf(row)}
							onChoose={open}
						/>
					);
				})}
				{off.map((row) => (
					<ValueRow
						control={
							can?.hide === undefined || !row.places
								? undefined
								: restore(
										() =>
											void action.run((ctx) => can.hide?.hideThing({ thing: row.thing, shown: true }, ctx)),
									)
						}
						Icon={icon(row.kind)}
						key={row.thing}
						label={t("turnedOff", nameOf(row))}
					/>
				))}
			</RowList>
			<ErrorLine text={action.error} />
			{restoring === undefined ? null : (
				<ConfirmSheet
					act={t("restore")}
					onClose={() => setRestoring(undefined)}
					onConfirm={async (ctx) => {
						await can?.move?.removeThing({ thing: restoring.thing }, ctx);
					}}
					text={t("restoreText")}
					title={t("restoreTitle", nameOf(restoring))}
				/>
			)}
		</>
	);
}

const SETTINGS = { kind: "settings" } as const;
const INFO = ["info"] as const;
const CHILDREN = ["children"] as const;
