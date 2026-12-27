// 加进“偏好设置”的一组：运行命令或发布前要不要问，做完了要不要提醒。以后零散的开关也放这里，不另开一栏。

import { type FacetSelf, oneOf } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	NotAvailable,
	PickRow,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type PreferenceControlProps, preferenceView } from "@earendil-works/pi-roam/v1/web/preferences";
import { CommandMode, DEFAULT_MODE, MODES } from "./guard.ts";
import { messages } from "./messages.ts";
import { MODE_WORDS } from "./mode-picker.tsx";
import { useTurnOn } from "./notify.tsx";
import { turnOff, useNotifyState } from "./notify-switch.ts";
import { hooty } from "./plugin.ts";

// 这两项都不是跟着人走的偏好：一个全局共用，一个只管这个浏览器。声明只用来在“偏好设置”里占一行，值不存在这里。
const AskBeforeRow = hooty.preference("ask-before", { version: 1, schema: oneOf(...MODES), default: DEFAULT_MODE });
const NotifyRow = hooty.preference("notify", { version: 1, schema: oneOf("on", "off"), default: "off" });

const READ = ["mode", "editable"] as const;

export function preferenceRows(self: FacetSelf): void {
	const group = messages.message("confirm");
	preferenceView(self, {
		preference: AskBeforeRow,
		title: messages.message("askBefore"),
		group,
		description: messages.message("askBeforeTip"),
		component: AskBefore,
	});
	preferenceView(self, { preference: NotifyRow, title: messages.message("notify"), group, component: Notify });
}

function AskBefore({ label, description }: PreferenceControlProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(CommandMode, {}, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (held === undefined) return null;
	const { mode, editable } = held.data;
	return (
		<>
			<PickRow
				data={{ "data-hooty-ask-before": mode }}
				description={editable ? description : t("askOwnerOnly")}
				label={label}
				onPick={
					editable && !action.pending
						? (mode) => void action.run((ctx) => held.plain.setMode({ mode }, ctx))
						: undefined
				}
				options={MODES.map((value) => ({ value, label: t(MODE_WORDS[value]) }))}
				value={mode}
			/>
			{action.error !== undefined && <ErrorLine text={action.error} />}
		</>
	);
}

/** 说明跟着浏览器的状态变，所以自己写，不用登记时的那句。 */
function Notify({ label }: PreferenceControlProps) {
	const { t } = useMessages(messages);
	const state = useNotifyState();
	const turn = useTurnOn();
	const stuck = state === "none" || state === "blocked";
	return (
		<SwitchRow
			checked={state === "on"}
			data={{ "data-hooty-notify": state }}
			description={t(state === "none" ? "notifyNone" : state === "blocked" ? "notifyBlocked" : "notifyTip")}
			label={label}
			onChange={stuck ? undefined : (on) => (on ? turn() : turnOff())}
		/>
	);
}
