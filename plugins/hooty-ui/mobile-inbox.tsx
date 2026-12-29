// 保留主机对请求的最新读取和答复权限。手机只排版，不单独解释命令或提交答复。
import { Button, SegmentedControl } from "@earendil-works/elanor-react";
import { type RequestId, RequestInbox, type RequestInboxPage, type Static } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	ChevronRightIcon,
	ErrorLine,
	ExpandMoreIcon,
	FolderIcon,
	type Held,
	homePath,
	InboxIcon,
	PolicyIcon,
	RequestSheet,
	RowNote,
	TaskAltIcon,
	useAction,
	useHeld,
	useLinkHref,
	useMe,
	useMessages,
	useRequest,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { messages } from "./messages.ts";
import styles from "./mobile.module.css";
import { badgeText, historyStatus, requestPlace } from "./mobile-list.ts";
import type { Asking, useWaiting } from "./waiting.tsx";

type Section = "mobilePending" | "mobileHistory";

export function Inbox({ waiting }: { readonly waiting: ReturnType<typeof useWaiting> }) {
	const asking = waiting?.kind === "ready" ? waiting.rows : undefined;
	const { t } = useMessages(messages);
	const href = useLinkHref();
	const [section, show] = useState<Section>("mobilePending");
	const pendingCount = asking?.length ?? 0;
	return (
		<>
			<h1>{t("mobileInbox")}</h1>
			<SegmentedControl.Root<Section>
				className={styles.segment}
				aria-label={t("mobileInbox")}
				value={[section]}
				onValueChange={([next]) => {
					if (next !== undefined) show(next);
				}}
			>
				<SegmentedControl.Item value="mobilePending" data-hooty-mobile-waiting="">
					<span>{t("mobilePending")}</span>
					{pendingCount > 0 ? <span className={styles.tabCount}>{badgeText(pendingCount)}</span> : null}
				</SegmentedControl.Item>
				<SegmentedControl.Item value="mobileHistory" data-hooty-mobile-history="">
					{t("mobileHistory")}
				</SegmentedControl.Item>
			</SegmentedControl.Root>
			{section === "mobileHistory" ? (
				<History />
			) : waiting?.kind === "failed" ? (
				<ErrorLine text={waiting.error} />
			) : waiting?.kind === "unavailable" ? (
				<RowNote>{waiting.why ?? t("mobileNoAccess")}</RowNote>
			) : asking === undefined ? (
				<RowNote>{t("mobileLoading")}</RowNote>
			) : asking.length === 0 ? (
				<div className={styles.emptyCard} data-hooty-mobile-inbox-empty="">
					<span className={styles.emptyGlyph} data-tone="success">
						<TaskAltIcon />
					</span>
					<strong>{t("mobileAllHandled")}</strong>
					<small>{t("mobileNoWaiting")}</small>
					<Button hierarchy="secondary" onClick={() => show("mobileHistory")}>
						{t("mobileViewHistory")}
					</Button>
				</div>
			) : (
				<Waiting rows={asking} />
			)}
			<a className={styles.row} data-hooty-mobile-inbox="" href={href(homePath(["~inbox"], CodingApp))}>
				<span className={styles.glyph} data-tone="soft">
					<InboxIcon />
				</span>
				<strong>{t("mobileInboxAll")}</strong>
				<ChevronRightIcon />
			</a>
		</>
	);
}

function Waiting({ rows }: { readonly rows: readonly Asking[] }) {
	// 只默认展开进入时的第一条。处理完或电脑撤回时不在同一位置自动放上下一条的允许按钮；其余项由用户主动点击展开。
	const [opened, setOpened] = useState<RequestId | undefined>(() => rows[0]?.request);
	return rows.map((row) =>
		row.request === opened ? (
			<OpenRequest key={row.request} row={row} />
		) : (
			<button
				type="button"
				key={row.request}
				className={styles.row}
				data-hooty-mobile-request=""
				onClick={() => setOpened(row.request)}
			>
				<span className={styles.glyph} data-tone="warn">
					<PolicyIcon />
				</span>
				<span className={styles.copy}>
					<strong>{row.name}</strong>
					<small className={styles.clamp2}>{row.what}</small>
				</span>
				<ExpandMoreIcon />
			</button>
		),
	);
}

function OpenRequest({ row }: { readonly row: Asking }) {
	const { t } = useMessages(messages);
	const state = useRequest(row.request);
	return (
		<section className={styles.approval} data-hooty-mobile-approval="">
			{state.failed ? (
				<Button hierarchy="secondary" onClick={state.retry}>
					{t("mobileRetry")}
				</Button>
			) : (
				<RequestSheet
					state={state}
					requester={<RequestRow request={row.request} name={row.name} what={t("waiting")} tone="warn" />}
				/>
			)}
		</section>
	);
}

function RequestRow({
	request,
	name,
	what,
	tone = "info",
}: {
	readonly request: RequestId;
	readonly name: string;
	readonly what: string;
	readonly tone?: "info" | "success" | "warn" | "danger" | "soft";
}) {
	const href = useLinkHref();
	return (
		<a className={styles.row} data-hooty-mobile-request="" href={href(homePath(["~inbox", request], CodingApp))}>
			<span className={styles.glyph} data-tone={tone}>
				<FolderIcon />
			</span>
			<span className={styles.copy}>
				<strong>{name}</strong>
				<small className={styles.clamp2}>{what}</small>
			</span>
			<ChevronRightIcon />
		</a>
	);
}

function historyTone(
	kind: NonNullable<Static<typeof RequestInboxPage>["rows"][number]["outcome"]>["kind"] | undefined,
) {
	if (kind === "resolved") return "success" as const;
	if (kind === "declined") return "danger" as const;
	return "soft" as const;
}

const REVISION = ["revision"] as const;

function History() {
	const { t } = useMessages(messages);
	const me = useMe();
	const hold = useHeld(RequestInbox, me?.kind === "person" ? {} : undefined, REVISION);
	if (me?.kind !== "person" || hold.kind === "unavailable") return <RowNote>{t("mobileNoAccess")}</RowNote>;
	if (hold.kind === "loading") return <RowNote>{t("mobileLoading")}</RowNote>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	return <Records key={`${me.person}:${hold.held.data.revision}`} inbox={hold.held} />;
}

function Records({ inbox }: { readonly inbox: Held<typeof RequestInbox, typeof REVISION> }) {
	const { t } = useMessages(messages);
	const [page, setPage] = useState<Static<typeof RequestInboxPage>>();
	const { overlap, run, pending, error } = useAction(inbox);
	useEffect(() => {
		let active = true;
		void overlap((ctx) => inbox.plain.page({ closed: true, limit: 25 }, ctx)).then((reply) => {
			if (active && reply.kind === "done") setPage(reply.value);
		});
		return () => {
			active = false;
		};
	}, [overlap, inbox]);
	const more = async () => {
		const after = page?.next;
		const reply = await run((ctx) =>
			inbox.plain.page({ closed: true, limit: 25, ...(after === undefined ? {} : { after }) }, ctx),
		);
		if (reply.kind === "done") setPage({ ...reply.value, rows: [...(page?.rows ?? []), ...reply.value.rows] });
	};
	return (
		<>
			{page === undefined && error === undefined ? <RowNote>{t("mobileLoading")}</RowNote> : null}
			{page?.rows.length === 0 ? <RowNote>{t("mobileNoHistory")}</RowNote> : null}
			{page && page.rows.length > 0 ? (
				<div className={styles.card}>
					{page.rows.map((row) => {
						const label = historyStatus(row.outcome?.kind);
						return (
							<RequestRow
								key={row.request}
								request={row.request}
								name={requestPlace(row.place)}
								tone={historyTone(row.outcome?.kind)}
								what={label === undefined ? row.description : `${t(label)} · ${row.description}`}
							/>
						);
					})}
				</div>
			) : null}
			<ErrorLine text={error} />
			{page?.next !== undefined || error !== undefined ? (
				<Button hierarchy="tertiary" pending={pending} onClick={more}>
					{t(error !== undefined ? "mobileRetry" : "more")}
				</Button>
			) : null}
		</>
	);
}
