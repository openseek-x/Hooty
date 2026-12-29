// 全局设置和项目设置共用的几块：在弹窗里原地点开条目、直接画出生效的那一份、同一类条目的列表。

import { Button } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	AddIcon,
	AddThing,
	ChevronLeftIcon,
	ChevronRightIcon,
	ChoiceRow,
	ErrorLine,
	inEffectOf,
	RowList,
	ThingPart,
	useKindGrouping,
	useKindIcon,
	useLinks,
	useManagedThings,
	useNames,
	useWorkspace,
	type ViewHost,
	ViewHostProvider,
} from "@earendil-works/pi-roam/v1/web";
import type { ListKind } from "@earendil-works/pi-roam/v1/web/kit";
import type { PreferenceSectionProps } from "@earendil-works/pi-roam/v1/web/preferences";
import { ThingSettingsPane } from "@earendil-works/pi-roam/v1/web/things";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import styles from "./settings.module.css";

/**
 * 在这一栏里点开 `workspace` 的某个条目，就在原地换成它的设置，上面有一行返回；去别处的照旧换页面。
 * `at` 是这一栏在地址里已经占的部分，`piece` 是它后面的。
 */
export function InPlace({
	workspace,
	at,
	piece,
	onPiece,
	back,
	afterThing,
	children,
}: PreferenceSectionProps & {
	readonly workspace: WorkspaceId;
	readonly at: readonly string[];
	readonly back: string;
	readonly afterThing?: (thing: ThingId) => ReactNode;
	readonly children: ReactNode;
}) {
	const links = useLinks();
	const host = useMemo<ViewHost>(
		() => ({
			open: (target, to) => {
				const here = to?.kind === "settings" && target.workspace === workspace;
				if (here && target.kind === "thing") onPiece([...at, target.thing], "replace");
				else if (here && target.kind === "workspace") onPiece(at, "replace");
				else links.open(target, to);
			},
		}),
		[links, workspace, at, onPiece],
	);
	// 从地址里读回来的；不是这里的条目时，上游的面板会自己退回这一栏。
	const thing = piece[0] as ThingId | undefined;
	return (
		<ViewHostProvider value={host}>
			{thing === undefined ? (
				children
			) : (
				<>
					<Back label={back} onBack={() => onPiece(at, "replace")} />
					<div className={styles.pane}>
						<ThingSettingsPane key={thing} manage={THING_MANAGE} thing={thing} workspace={workspace} />
						{afterThing?.(thing)}
					</div>
				</>
			)}
		</ViewHostProvider>
	);
}

const THING_MANAGE = ["move", "delete"] as const;

/** 返回上一级；换到下一级时焦点落在它上面，键盘用的人不会丢了位置。 */
export function Back({ label, onBack }: { readonly label: string; readonly onBack: () => void }) {
	const button = useRef<HTMLButtonElement>(null);
	useEffect(() => button.current?.focus({ preventScroll: true }), []);
	return (
		<div className={styles.back}>
			<Button
				data-hooty-settings-back=""
				density="compact"
				hierarchy="tertiary"
				iconStart={<ChevronLeftIcon />}
				onClick={onBack}
				ref={button}
			>
				{label}
			</Button>
		</div>
	);
}

/** 每个位置只有一份的设置（默认模型、技能……）：直接画出现在生效的那一份；没有就给一行添加。 */
export function InEffect({ workspace, kind }: { readonly workspace: WorkspaceId; readonly kind: OneKind }) {
	const names = useNames();
	const hold = useManagedThings(workspace, { kind });
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const row = inEffectOf(hold.rows, kind.name);
	if (row === undefined) return <Things add={names.kind(kind.name)} kind={kind} workspace={workspace} />;
	return <ThingPart part="Settings" readOnly={row.from !== null} thing={row.thing} workspace={workspace} />;
}

/** 一类条目，或者有同一种用处的几类（模型服务）。 */
type OneKind = Extract<ListKind, { readonly kind: string }>;

/** 加在 `workspace` 的同一类条目，一个一行，最后一行是添加。点开由 `InPlace` 接住。 */
export function Things({
	workspace,
	kind,
	add,
}: {
	readonly workspace: WorkspaceId;
	readonly kind: OneKind;
	readonly add: string;
}) {
	const names = useNames();
	const icon = useKindIcon();
	const links = useLinks();
	const grouping = useKindGrouping();
	const hold = useManagedThings(workspace, { kind, from: "here" });
	const place = useWorkspace(workspace, MAKES);
	const [adding, setAdding] = useState(false);
	const makes = place.kind === "ready" ? place.held.data.makes : undefined;
	const offered = makes?.some((each) => each === kind.name || grouping?.groupOf(each).key === kind.name) === true;
	const rows = hold.kind === "ready" ? hold.rows : [];
	const open = (thing: ThingId) => links.open({ kind: "thing", workspace, thing }, SETTINGS);
	return (
		<>
			{rows.length === 0 && !offered ? null : (
				<RowList data={{ "data-hooty-things": kind.name }}>
					{rows.map((row) => (
						<ChoiceRow
							data={{ "data-hooty-thing": row.thing }}
							end={<ChevronRightIcon />}
							Icon={icon(row.kind)}
							key={row.thing}
							name={names.thing(row.kind, row.name)}
							onChoose={() => open(row.thing)}
						/>
					))}
					{offered ? (
						<ActionRow
							data={{ "data-hooty-add": kind.name }}
							Icon={AddIcon}
							label={add}
							onChoose={() => setAdding(true)}
						/>
					) : null}
				</RowList>
			)}
			<ErrorLine text={hold.kind === "failed" ? hold.error : undefined} />
			{adding ? (
				<AddThing
					// 只有一种可加的，直接到填写那一步。
					{...(kind.kind === "interface" ? { kind } : { start: { kind: kind.name } })}
					onAdded={(added) => {
						setAdding(false);
						if (added.kind === "thing") open(added.thing);
					}}
					onClose={() => setAdding(false)}
					title={add}
					workspace={workspace}
				/>
			) : null}
		</>
	);
}

const SETTINGS = { kind: "settings" } as const;
const MAKES = ["makes"] as const;
