// AI 停下来问人的那几张卡片，会话里和收件箱里是同一张：先说它要做什么，再给看具体是什么，最后两个按钮。

import { Button, Notice, Stack, Text } from "@earendil-works/elanor-react";
import type { FacetSelf, Static } from "@earendil-works/pi-roam/v1";
import {
	CodeText,
	PublicIcon,
	type RequestFormProps,
	requestForm,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import styles from "./approval.module.css";
import { CommandApproval } from "./guard.ts";
import type { Risk } from "./guard-rules.ts";
import { messages } from "./messages.ts";
import { DAYS, PublishApproval } from "./publishing.ts";

type Command = Static<typeof CommandApproval.input>;
type Publish = Static<typeof PublishApproval.input>;
type Props<Input> = RequestFormProps<Input, { allow: boolean }>;

const WORDS = {
	delete: "riskDelete",
	disk: "riskDisk",
	admin: "riskAdmin",
	system: "riskSystem",
	stop: "riskStop",
	git: "riskGit",
	send: "riskSend",
	install: "riskInstall",
	script: "riskScript",
	data: "riskData",
	app: "riskApp",
	self: "riskSelf",
	any: "riskAny",
} as const satisfies Record<Risk, string>;

export function approvals(self: FacetSelf): void {
	requestForm(self, CommandApproval, CommandForm, {
		title: messages.message("askTitle"),
		icon: TerminalIcon,
		description: Why,
		keepDraft: true,
	});
	requestForm(self, PublishApproval, PublishForm, {
		title: messages.message("askTitle"),
		icon: PublicIcon,
		description: WhoSees,
		keepDraft: true,
	});
}

function Why({ input }: { readonly input: Command }) {
	const { t } = useMessages(messages);
	return t(WORDS[input.risk]);
}

function CommandForm(props: Props<Command>) {
	return (
		<Approval {...props}>
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: 命令长了要能用键盘滚动。 */}
			<pre className={styles.command} data-hooty-command="" tabIndex={0}>
				<CodeText code={props.input.command} language="bash" />
			</pre>
		</Approval>
	);
}

function WhoSees({ input }: { readonly input: Publish }) {
	const { t } = useMessages(messages);
	if (input.who === "anyone") return t("publishAnyone");
	return input.who === "team" ? t("publishTeam", input.team) : t("publishMe");
}

function PublishForm(props: Props<Publish>) {
	const { t } = useMessages(messages);
	const { path, title, days, update } = props.input;
	return (
		<Approval {...props}>
			<dl className={styles.facts} data-hooty-publishing="">
				<dt>{t("publishTitle")}</dt>
				<dd>{title}</dd>
				{path !== "" && (
					<>
						<dt>{t("publishFrom")}</dt>
						<dd>{path}</dd>
					</>
				)}
				{update !== "" && (
					<>
						<dt>{t("publishUpdates")}</dt>
						<dd>{update}</dd>
					</>
				)}
				{(days > 0 || update === "") && (
					<>
						<dt>{t("publishUntil")}</dt>
						<dd>{t("publishDays", days || DAYS)}</dd>
					</>
				)}
			</dl>
		</Approval>
	);
}

/** 具体是什么、允许和不允许。 */
function Approval<Input>({
	children,
	status,
	canAnswer,
	refreshing,
	pending,
	failed,
	answer,
	decline,
}: Props<Input> & { readonly children: ReactNode }) {
	const { t } = useMessages(messages);
	// 答完还留着上面的内容，回头能看到当时放行的是什么。重新读取的一瞬间按钮只是点不了，不消失。
	const asking = canAnswer || (refreshing && status === "open");
	const busy = pending || !canAnswer;
	return (
		<Stack align="stretch" gap="small">
			{children}
			{status === "resolved" && <Text>{t("askAllowed")}</Text>}
			{failed && (
				<Notice.Root live={false} semantic="negative">
					<Notice.Icon />
					<Notice.Title role="alert">{t("askFailed")}</Notice.Title>
				</Notice.Root>
			)}
			{asking && (
				<Stack align="end">
					<Stack align="center" direction="row" gap="small">
						<Button
							data-hooty-refuse=""
							disabled={busy}
							hierarchy="secondary"
							onClick={() => void decline()}
							type="button"
						>
							{t("askRefuse")}
						</Button>
						<Button
							data-hooty-allow=""
							disabled={busy}
							hierarchy="primary"
							onClick={() => void answer({ allow: true })}
							type="button"
						>
							{t("askAllow")}
						</Button>
					</Stack>
				</Stack>
			)}
		</Stack>
	);
}
