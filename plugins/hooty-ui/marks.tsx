// 状态标记：全产品只用猫头鹰的眼睛。正在做：左右看；做完了：眯起来，点开看过就消失；出错：红色图标，不用眼睛。
// “等你回话”瞪大眼睛：侧边栏里的由 waiting.tsx 画，提问卡片上没有可替换的组件，由 chat.module.css 画。

import { Tooltip } from "@earendil-works/elanor-react";
import { messages as sessions } from "@earendil-works/pi-roam/v1/sessions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { SessionMarkProps } from "@earendil-works/pi-roam/v1/web/sessions";
import type { WorkingMarkProps } from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./marks.module.css";

export function Working({ working, className }: WorkingMarkProps) {
	return (
		<span
			aria-hidden="true"
			className={`${styles.eyes} ${className ?? ""}`}
			data-hooty-eyes={working ? "working" : "still"}
			data-working={working ? "" : undefined}
		/>
	);
}

/** 沿用上游的 data-session-mark 和读屏名称，只换画法。 */
export function Mark({ status, reason }: SessionMarkProps) {
	const { t } = useMessages(sessions);
	switch (status) {
		case "idle":
			return <span aria-hidden="true" className={styles.slot} data-session-mark={status} />;
		case "working":
			return (
				<span aria-label={t("markWorking")} className={styles.slot} data-session-mark={status} role="img">
					<Working working />
				</span>
			);
		case "unread":
			return (
				<span aria-label={t("markUnread")} className={styles.slot} data-session-mark={status} role="img">
					<span className={styles.done} />
				</span>
			);
		case "failed": {
			const mark = (
				<span
					aria-label={reason === undefined ? t("markFailed") : t("markFailedWhy", reason)}
					className={styles.slot}
					data-session-mark={status}
					role="img"
				>
					<Failed />
				</span>
			);
			if (reason === undefined) return mark;
			return (
				<Tooltip.Root>
					<Tooltip.Trigger delay={300} render={mark} />
					<Tooltip.Portal>
						<Tooltip.Positioner side="top">
							<Tooltip.Popup data-session-mark-reason="">{reason}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			);
		}
	}
}

function Failed() {
	return (
		<svg aria-hidden="true" className={styles.failed} viewBox="0 0 16 16" fill="none" stroke="currentColor">
			<circle cx="8" cy="8" r="6.2" strokeWidth="1.5" />
			<path d="M8 4.8v3.9M8 11v.2" strokeLinecap="round" strokeWidth="1.7" />
		</svg>
	);
}
