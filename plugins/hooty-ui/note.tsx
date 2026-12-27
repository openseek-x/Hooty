// 写给 AI 的说明，直接在框里写，停笔就存。全局一份，每个项目各一份，两份都会给 AI 看。
// 还没有说明时，第一次写才新建，所以光是打开设置不会留下空的说明。

import { TextArea } from "@earendil-works/elanor-react";
import { type Context, forbidden, type Host, mayMake, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type InstructionsId, InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import {
	ErrorLine,
	NotAvailable,
	RowNote,
	useAction,
	useHost,
	useMakeIn,
	useManagedThings,
	useMessages,
	useThing,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./settings.module.css";

type NoteProps = {
	readonly workspace: WorkspaceId;
	readonly label: string;
	readonly hint: string;
	readonly tip: string;
};

export function Note(props: NoteProps) {
	const { workspace } = props;
	const hold = useManagedThings(workspace, { kind: InstructionsKind, from: "here" });
	const place = useWorkspace(workspace, MAKES);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (place.kind === "failed") return <ErrorLine text={place.error} />;
	if (hold.kind === "unavailable" || place.kind === "unavailable") return <NotAvailable />;
	if (hold.kind !== "ready" || place.kind !== "ready") return null;
	// 有好几份时每份一个框，按新建的先后排（id 是按时间递增的）。
	const notes = hold.rows
		.filter((row) => row.letIn)
		.map((row) => row.thing as string as InstructionsId)
		.sort();
	const { makes } = place.held.data;
	const [first, ...others] = notes;
	return (
		<>
			<Editor {...props} makes={makes !== undefined && mayMake(makes, InstructionsKind)} thing={first} />
			{others.map((thing) => (
				<Editor {...props} key={thing} makes={false} thing={thing} tip="" />
			))}
		</>
	);
}

const MAKES = ["makes"] as const;

/** 停笔多久（毫秒）后保存，和上游的说明编辑框一样。 */
const SAVE_AFTER = 800;

/**
 * 一份说明还没存完的字：`want` 是等着存的，`last` 是正在存的，`made` 是刚新建、列表里还没出现的那份。
 * 放在组件外面，关掉弹窗也会存完；马上再打开，接着用同一份，不会新建出两份。
 */
type Queue = { want: string | undefined; last: string; out: boolean; made: InstructionsId | undefined };
const queues = new WeakMap<Host, Map<string, Queue>>();

function useQueue(host: Host, workspace: WorkspaceId, thing: InstructionsId | undefined): Queue {
	// 只有新建时没有编号。已有说明即使变成列表第一项也只能接手自己的队列。
	const key = thing ?? workspace;
	const queue = useMemo<Queue>(
		() => queues.get(host)?.get(key) ?? { want: undefined, last: "", out: false, made: undefined },
		[host, key],
	);
	useLayoutEffect(() => {
		let all = queues.get(host);
		if (all === undefined) {
			all = new Map();
			queues.set(host, all);
		}
		if (thing !== undefined) all.delete(workspace);
		all.set(key, queue);
		return () => {
			if (!queue.out && queue.want === undefined && queue.made === undefined && all.get(key) === queue)
				all.delete(key);
		};
	}, [host, key, queue, thing, workspace]);
	return queue;
}

function Editor({
	workspace,
	thing,
	makes,
	label,
	hint,
	tip,
}: NoteProps & {
	/** 没有就是还没写过。 */
	readonly thing: InstructionsId | undefined;
	readonly makes: boolean;
}) {
	const { t } = useMessages(messages);
	const host = useHost();
	const makeIn = useMakeIn();
	const action = useAction();
	const hold = useThing(InstructionsKind, workspace, thing, NO_READ);
	const access = hold.kind === "ready" ? hold.held.can : undefined;
	const stored = useWatch(access?.read?.text);
	const text = thing === undefined ? "" : stored;
	const writable = thing === undefined ? makes : access?.edit !== undefined;
	const queue = useQueue(host, workspace, thing);
	const [draft, setDraft] = useState<{ queue: Queue; text: string }>();
	const [savedFor, setSavedFor] = useState<Queue>();
	const saved = savedFor === queue;
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

	const save = async () => {
		clearTimeout(timer.current);
		if (queue.out) return;
		queue.out = true;
		while (queue.want !== undefined) {
			const next = queue.want;
			queue.want = undefined;
			queue.last = next;
			const result = await action.overlap(async (ctx) => {
				// 保存开始后另一端可能删除这份说明，不能用当前位置的新编号替代原目标。
				const to = thing ?? queue.made;
				if (to !== undefined) await write(host, workspace, to, next, ctx);
				else if (next.trim() !== "")
					queue.made = (await makeIn(workspace, InstructionsKind, { name: label, input: { text: next } }, ctx))
						.thing as InstructionsId;
			});
			if (result.kind === "failed") {
				// 留着没存上的，再写一个字或者离开时重试。
				queue.want ??= next;
				break;
			}
		}
		queue.out = false;
		setSavedFor(queue.want === undefined ? queue : undefined);
	};
	const leaving = useRef(save);
	useLayoutEffect(() => {
		leaving.current = save;
	});
	useLayoutEffect(
		() => () => {
			clearTimeout(timer.current);
			if (queue.want !== undefined) void leaving.current();
		},
		[queue],
	);

	if (text === undefined) return hold.kind === "failed" ? <ErrorLine text={hold.error} /> : null;
	// 存好了就跟着最新的走：别人改了，这里也会变。
	if (draft && (draft.queue !== queue || (draft.text === text && !queue.out && queue.want === undefined)))
		setDraft(undefined);
	const value = draft?.queue === queue ? draft.text : (queue.want ?? (queue.out ? queue.last : text));
	if (!writable && value === "") return tip === "" ? null : <RowNote>{t("noNote")}</RowNote>;
	return (
		<div className={styles.note}>
			<TextArea
				aria-label={label}
				data-hooty-note={thing ?? ""}
				onBlur={() => {
					if (queue.want !== undefined) void save();
				}}
				onValueChange={(next: string) => {
					clearTimeout(timer.current);
					setDraft({ queue, text: next });
					setSavedFor(undefined);
					queue.want = next;
					timer.current = setTimeout(() => void save(), SAVE_AFTER);
				}}
				placeholder={hint}
				readOnly={!writable}
				rows={5}
				value={value}
			/>
			<output>
				{saved || tip !== "" ? (
					<RowNote>{[saved ? t("noteSaved") : "", tip].filter(Boolean).join(" ")}</RowNote>
				) : null}
			</output>
			<ErrorLine text={action.error} />
		</div>
	);
}

const NO_READ = [] as const;

async function write(host: Host, workspace: WorkspaceId, thing: InstructionsId, text: string, ctx: Context) {
	const ref = await host.get(InstructionsKind.contract, { workspace, thing }, ctx);
	try {
		if (ref.set === undefined) throw forbidden("hooty: no Edit on these instructions");
		await ref.set({ text }, ctx);
	} finally {
		ref.release();
	}
}
