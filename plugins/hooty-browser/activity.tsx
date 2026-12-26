import { CloseSmallIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { BrowserTab } from "./contract.ts";
import type { ActivityUpdate, Step, Target } from "./host/activity.ts";
import { messages } from "./messages.ts";
import styles from "./pane.module.css";

const labels = {
	grant: "stepGrant",
	release: "stepRelease",
	open: "stepOpen",
	read: "stepRead",
	screenshot: "stepScreenshot",
	click: "stepClick",
	fill: "stepFill",
	check: "stepCheck",
	select: "stepSelect",
	scroll: "stepScroll",
	press: "stepPress",
	wait: "stepWait",
	navigate: "stepNavigate",
	reload: "reload",
	back: "back",
	forward: "forward",
} as const;
const states = {
	done: "stepDone",
	working: "stepWorking",
	blocked: "stepBlocked",
	accepted: "stepAccepted",
	settled: "stepSettled",
	unknown: "stepUnknown",
	failed: "stepFailed",
} as const;
export function StepSummary({ step }: { step: Step }) {
	const { t } = useMessages(messages);
	return (
		<>
			{t(labels[step.kind])} · {t(states[step.state])}
		</>
	);
}
export function ActivityPanel({
	activity,
	hide,
	change,
	close,
}: {
	activity: ActivityUpdate;
	hide: boolean;
	change: (hide: boolean) => void;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	return (
		<section data-activity-panel="" className={styles.mediaSettings}>
			<header>
				<strong>{t("stepTitle")}</strong>
				<button
					type="button"
					data-drawer-close=""
					aria-label={t("close")}
					onClick={close}
				>
					<CloseSmallIcon />
				</button>
			</header>
			<ol className={styles.steps}>
				{[...activity.steps].reverse().map((step) => (
					<li key={step.id} data-step={step.kind} data-result={step.state}>
						<time>{new Date(step.at).toLocaleTimeString()}</time>
						<StepSummary step={step} />
					</li>
				))}
			</ol>
			<label>
				<input
					type="checkbox"
					checked={!hide}
					data-show-cursor=""
					onChange={(e) => change(!e.target.checked)}
				/>
				{t("stepShow")}
			</label>
			<p>{t("stepNote")}</p>
		</section>
	);
}
// Draw over, never into, the browser frame. The page and the remote device cannot see this overlay.
export function AgentTarget({
	row,
	target,
	step,
}: {
	row: BrowserTab;
	target: Target;
	step: Step;
}) {
	const [expired, expire] = useState(false);
	useEffect(() => {
		const timeout = setTimeout(
			() => expire(true),
			Math.max(0, target.at + 2400 - Date.now()),
		);
		return () => clearTimeout(timeout);
	}, [target.at]);
	const { epoch, rev, width, height, rect } = target;
	if (
		expired ||
		row.private ||
		row.holder !== "agent" ||
		row.epoch !== epoch ||
		row.documentRev !== rev ||
		row.loading ||
		row.viewportWidth !== width ||
		row.viewportHeight !== height ||
		step.id !== target.id
	)
		return null;
	return (
		<div
			className={styles.targetLayer}
			style={{
				width: `min(100cqw, ${(100 * width) / height}cqh)`,
				aspectRatio: `${width}/${height}`,
			}}
		>
			<div
				data-agent-target={step.kind}
				className={styles.target}
				style={{
					left: `${(rect.x / width) * 100}%`,
					top: `${(rect.y / height) * 100}%`,
					width: `${(rect.width / width) * 100}%`,
					height: `${(rect.height / height) * 100}%`,
				}}
			>
				<svg viewBox="0 0 22 25" aria-hidden="true">
					<path
						d="M2 2L20 15L12 16L8 23Z"
						stroke="white"
						strokeWidth="1.8"
						strokeLinejoin="round"
						fill="currentColor"
					/>
				</svg>
			</div>
			<div
				className={styles.targetCaption}
				style={{ [rect.y > height / 2 ? "top" : "bottom"]: 10 }}
			>
				Hooty · <StepSummary step={step} />
			</div>
		</div>
	);
}
