// 问“这条命令可以运行吗”的那张卡片，会话里和收件箱里是同一张：先说它要做什么，再给整条命令，最后两个按钮。

import { Button, Notice, Stack, Text } from "@earendil-works/elanor-react";
import type { FacetSelf, Static } from "@earendil-works/pi-roam/v1";
import {
	CodeText,
	type RequestFormProps,
	requestForm,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import styles from "./approval.module.css";
import { CommandApproval } from "./guard.ts";
import type { Risk } from "./guard-rules.ts";
import { messages } from "./messages.ts";

type Input = Static<typeof CommandApproval.input>;
type Props = RequestFormProps<Input, Static<typeof CommandApproval.answer>>;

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

export function commandApproval(self: FacetSelf): void {
	requestForm(self, CommandApproval, ApprovalForm, {
		title: messages.message("askTitle"),
		icon: TerminalIcon,
		description: Why,
		keepDraft: true,
	});
}

function Why({ input }: { readonly input: Input }) {
	const { t } = useMessages(messages);
	return t(WORDS[input.risk]);
}

function ApprovalForm({ input, status, canAnswer, refreshing, pending, failed, answer, decline }: Props) {
	const { t } = useMessages(messages);
	// 答完还留着命令，回头能看到当时放行的是什么。重新读取的一瞬间按钮只是点不了，不消失。
	const asking = canAnswer || (refreshing && status === "open");
	const busy = pending || !canAnswer;
	return (
		<Stack align="stretch" gap="small">
			{/* biome-ignore lint/a11y/noNoninteractiveTabindex: 命令长了要能用键盘滚动。 */}
			<pre className={styles.command} data-hooty-command="" tabIndex={0}>
				<CodeText code={input.command} language="bash" />
			</pre>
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
