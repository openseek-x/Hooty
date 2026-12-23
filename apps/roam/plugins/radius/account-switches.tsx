// What the Pi adds on sign-in: Radius's models and the MCP server. Only the owner turns either switch, and neither one a
// lock from the config files fixes (`fixed`).
// Hooty：云端没有的那个开关不显示，两个都没有就整块不显示。

import { HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import type { Managed } from "./account-settings.tsx";
import type { AccountSwitch } from "./contract.ts";
import { messages } from "./messages.ts";

/** The two independent switches in Global → Radius. */
export function AccountSwitches({
	gateway,
	manage,
	owner,
	fixed,
}: {
	readonly gateway: string;
	readonly manage: Managed;
	readonly owner: boolean;
	readonly fixed: (field: AccountSwitch) => boolean;
}) {
	const { t } = useMessages(messages);
	const models = useWatch(manage.models);
	const tools = useWatch(manage.tools);
	const setModels = useAction(manage);
	const setTools = useAction(manage);
	if (models === undefined || tools === undefined) return null;
	const showTools = HOOTY_CLOUD.supports("tools", gateway);
	if (!HOOTY_CLOUD.has.models && !showTools) return null;
	return (
		<>
			<RowHeading>{t("modelsAndTools")}</RowHeading>
			{HOOTY_CLOUD.has.models ? (
				<>
					<RowList>
						<SwitchRow
							checked={models}
							data={{ "data-radius-models": "" }}
							description={t("modelsHint")}
							disabled={setModels.pending}
							label={t("modelsSwitch")}
							onChange={
								owner && !fixed("models")
									? (on) => setModels.run((ctx) => manage.setModels({ on }, ctx))
									: undefined
							}
						/>
					</RowList>
					<ErrorLine text={setModels.error} />
				</>
			) : null}
			{showTools ? (
				<>
					<RowList>
						<SwitchRow
							checked={tools}
							data={{ "data-radius-tools": "" }}
							description={t("toolsHint")}
							disabled={setTools.pending}
							label={t("toolsSwitch")}
							onChange={
								owner && !fixed("tools")
									? (on) => setTools.run((ctx) => manage.setTools({ on }, ctx))
									: undefined
							}
						/>
					</RowList>
					<ErrorLine text={setTools.error} />
				</>
			) : null}
			<RowNote>{t("integrationHint")}</RowNote>
		</>
	);
}
