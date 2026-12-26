// 输入框里的审批模式。新会话的选择只属于这次发送，已有会话的选择直接保存在服务端。
import type { PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import {
	CheckIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	LockIcon,
	Menu,
	PolicyIcon,
	useAction,
	useHeld,
	useHost,
	useMessages,
	usePopup,
	VisibilityIcon,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { type PrepareSession, StartSessionSetup } from "@earendil-works/pi-roam/v1/web/coding";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useContext, useLayoutEffect, useState } from "react";
import styles from "./chat.module.css";
import { type Choice, CommandMode, MODES, type Mode, SessionMode } from "./guard.ts";
import { messages } from "./messages.ts";

export const MODE_WORDS = { "read-only": "askReadOnly", risky: "askRisky", all: "askAll", off: "askOff" } as const;
const ICONS = { "read-only": VisibilityIcon, risky: PolicyIcon, all: LockIcon, off: WarningIcon };
const TIPS = { "read-only": "readOnlyTip", risky: "smartTip", all: "alwaysTip", off: "autoTip" } as const;
const GLOBAL = ["mode", "editable"] as const;
const SESSION = ["choice", "defaultMode", "editable"] as const;

export function ModePicker({ where }: ComposerButtonProps) {
	const setup = useContext(StartSessionSetup);
	if (where.session) return <SessionPicker key={where.session} session={where.session} />;
	return setup ? <NewPicker setup={setup} /> : null;
}

function NewPicker({ setup }: { setup: Set<PrepareSession> }) {
	const host = useHost<PiRoamPrincipal>();
	const [choice, pick] = useState<Choice>("inherit");
	const hold = useHeld(CommandMode, {}, GLOBAL);
	useLayoutEffect(() => {
		if (choice === "inherit") return;
		const prepare: PrepareSession = async (session, ctx) => {
			const ref = await host.get(SessionMode, { session }, ctx);
			try {
				await ref.setMode({ mode: choice }, ctx);
			} finally {
				ref.release();
			}
		};
		setup.add(prepare);
		return () => {
			setup.delete(prepare);
		};
	}, [host, setup, choice]);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const { mode, editable } = hold.held.data;
	return <Picker choice={choice} defaultMode={mode} editable={editable} onPick={pick} />;
}

function SessionPicker({ session }: { session: SessionId }) {
	const hold = useHeld(SessionMode, { session }, SESSION);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (!held) return null;
	return (
		<>
			<Picker
				{...held.data}
				busy={action.pending}
				onPick={(mode) => void action.run((ctx) => held.plain.setMode({ mode }, ctx))}
			/>
			{action.error && <ErrorLine text={action.error} />}
		</>
	);
}

function Picker({
	choice,
	defaultMode,
	editable,
	busy,
	onPick,
}: {
	choice: Choice;
	defaultMode: Mode;
	editable: boolean;
	busy?: boolean;
	onPick: (mode: Mode) => void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const mode = choice === "inherit" ? defaultMode : choice;
	const label = t(MODE_WORDS[mode]);
	const Icon = ICONS[mode];
	const title = editable ? t("modeTitle", label) : t("askOwnerOnly");
	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger
				disabled={!editable || !!busy}
				render={
					<button
						type="button"
						aria-label={t("modeTitle", label)}
						title={title}
						className={styles.mode}
						data-hooty-mode={mode}
						data-hooty-choice={choice}
					/>
				}
			>
				<Icon />
				<span>{label}</span>
				{editable && <KeyboardArrowDownIcon />}
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" side="top" sideOffset={6}>
					<Menu.Popup data-hooty-mode-menu="">
						{MODES.map((value) => (
							<Menu.Item
								aria-checked={mode === value}
								closeOnClick
								data-hooty-pick={value}
								endAdornment={mode === value ? <CheckIcon /> : undefined}
								key={value}
								onClick={() => onPick(value)}
								role="menuitemradio"
							>
								<span className={styles.modeLabel}>
									{t(MODE_WORDS[value])}
									<small>{t(TIPS[value])}</small>
								</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}
