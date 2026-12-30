// 进度只跟随发言自己的任务。加载或无任务时不让普通消息出现空壳。
import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	ErrorLine,
	type Held,
	KeyboardArrowDownIcon,
	RefreshIcon,
	StopCircleIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { BotFace } from "./bot-face.tsx";
import { AddReply } from "./bot-paper.tsx";
import s from "./dispatch.module.css";
import { composite, needsCheck, type Progress, retryable, WorkItem } from "./dispatch.ts";
import { messages } from "./messages.ts";
import { ProfileButton, ProfileCards } from "./room-profile.tsx";

const status = {
	queued: "dispatchQueued",
	waiting: "dispatchWaiting",
	running: "dispatchWorking",
	done: "dispatchDone",
	partial: "dispatchPartial",
	failed: "dispatchFailed",
	stopping: "dispatchStopping",
	stopped: "dispatchStopped",
	withdrawn: "dispatchStopped",
} as const;
const goals = { ideas: "dispatchIdeas", steps: "dispatchSteps", plan: "dispatchPlan" } as const;
const fields = ["view"] as const;
type Item = Held<typeof WorkItem, typeof fields>;

export function DispatchCard({ session, id, text }: { session: SessionId; id: string; text: string }) {
	const item = useHeld(WorkItem, composite(text) ? { session, id } : undefined, fields);
	if (item.kind === "failed") return <ErrorLine text={item.error} />;
	if (item.kind !== "ready" || !item.held.data.view) return null;
	const { progress } = item.held.data.view;
	return (
		<Task
			key={`${session}-${id}-${progress.attempt}`}
			held={item.held}
			progress={progress}
			personal={id.startsWith("p") || id.startsWith("s")}
		/>
	);
}
function Task({ held, progress, personal }: { held: Item; progress: Progress; personal: boolean }) {
	const action = useAction(held);
	const { id, attempt } = progress;
	const { stop, retry } = held.data.view!;
	const apply = (choice: "stop" | "retry") =>
		void action.run((ctx) => held.plain.act({ id, attempt, action: choice }, ctx));
	return (
		<>
			<DispatchProgress
				progress={progress}
				result={personal && attempt > 1 ? progress.summary : ""}
				pending={action.pending}
				stop={stop ? () => apply("stop") : undefined}
				retry={retry ? () => apply("retry") : undefined}
			/>
			<ErrorLine text={action.error} />
		</>
	);
}
type Controls = { progress: Progress; result: string; pending: boolean; stop?: () => void; retry?: () => void };
export function DispatchProgress({ progress, result, pending, stop, retry }: Controls) {
	const { t } = useMessages(messages);
	const { steps, state } = progress;
	const [expanded, toggle] = useState<boolean>();
	const open = expanded ?? (needsCheck(progress) || retryable(progress) || !!result);
	const count = steps.filter((step) => step.state === "done").length;
	const names = steps.map((step) => step.bot.name).join(steps[1]?.goal === "steps" ? " → " : " · ");
	return (
		<section className={s.card} data-dispatch={state} aria-label={t("dispatchTitle")}>
			<div className={s.head}>
				<Button
					type="button"
					hierarchy="tertiary"
					density="compact"
					className={s.toggle}
					aria-expanded={open}
					data-dispatch-toggle=""
					onClick={() => toggle(!open)}
					iconEnd={open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
				>
					<span className={s.faces} aria-hidden="true">
						{steps.map((step) => (
							<BotFace key={step.bot.bot} profile={step.bot} />
						))}
					</span>
					<span className={s.names} title={names}>
						{names}
					</span>
					<span className={s.count} aria-live="polite">
						{t(needsCheck(progress) ? "dispatchCheck" : status[state])} {count}/{steps.length}
					</span>
				</Button>
				{(stop || state === "stopping") && (
					<Button
						type="button"
						density="compact"
						hierarchy="tertiary"
						iconStart={<StopCircleIcon />}
						disabled={!stop || pending}
						data-dispatch-action="stop"
						onClick={stop}
					>
						{t("dispatchStop")}
					</Button>
				)}
				{retry && (
					<Button
						type="button"
						density="compact"
						hierarchy="secondary"
						iconStart={<RefreshIcon />}
						disabled={pending}
						data-dispatch-action="retry"
						onClick={retry}
					>
						{t("dispatchRetry")}
					</Button>
				)}
			</div>
			{open && (
				<ProfileCards>
					<Steps progress={progress} result={result} />
				</ProfileCards>
			)}
		</section>
	);
}
function Steps({ progress, result }: { progress: Progress; result: string }) {
	const { t } = useMessages(messages);
	const { steps, choice, state, summary } = progress;
	return (
		<div className={s.details}>
			{steps.map((step, i) => (
				<div key={step.bot.bot} data-dispatch-step={step.state}>
					<div className={s.row}>
						<ProfileButton speaker={step.bot} />
						<span>{step.task ?? t(goals[step.goal])}</span>
						<small>
							{t(
								needsCheck(progress) && step.pendingEffect
									? "dispatchCheck"
									: step.goal === "steps" && step.state === "waiting" && !choice
										? "dispatchDependency"
										: status[step.state],
							)}
						</small>
					</div>
					{step.output && <p data-selectable="">{step.output}</p>}
					{i === 0 && choice && !step.task && (
						<p className={s.choice} data-selectable="">
							<strong>{t("dispatchChoice")}</strong> · {choice}
						</p>
					)}
				</div>
			))}
			{needsCheck(progress) && <span>{t("roomCheckResult")}</span>}
			{!needsCheck(progress) && state === "failed" && <span>{t("dispatchFailedAll")}</span>}
			{!needsCheck(progress) && state === "partial" && !summary && <span>{t("dispatchNoSummary")}</span>}
			{result && (
				<div>
					<div className={s.row}>
						<strong>{t("dispatchSummary")}</strong>
						<AddReply answer={{ key: `dispatch-${progress.id}-${progress.attempt}`, markdown: result }} />
					</div>
					<p data-selectable="">{result}</p>
				</div>
			)}
		</div>
	);
}
