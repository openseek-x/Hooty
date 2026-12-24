// A forward's sheet, opened from its row in the port forwards' Settings: a bottom sheet on a phone, a small modal on a
// desktop, Back closing it.

import { Button, ProgressiveDisclosure, Stack } from "@earendil-works/elanor-react";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	type Action,
	ActionRow,
	ErrorLine,
	RowList,
	RowNote,
	RowSheet,
	SettingsEthernetIcon,
	SwitchRow,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { RefObject } from "react";
import type { Forward, ForwardLink } from "./contract.ts";
import { Address } from "./forward-address.tsx";
import type { Managed } from "./forwards-settings.tsx";
import { OpenedBy, stateOf } from "./forwards-settings.tsx";
import { messages } from "./messages.ts";
import { SharePart } from "./share-part.tsx";

type Detail = {
	readonly row: Forward;
	readonly section: RefObject<HTMLElement | null>;
	readonly machine: MachineId;
	readonly manage: Managed | undefined;
	/** Hooty：有它的走限时分享，没有的是一直公开的开关。 */
	readonly link: ForwardLink | undefined;
};

/** Inside a phone's Session Settings drawer, expand the details in place instead of stacking another drawer. */
export function ForwardDisclosure(props: Detail) {
	const { t } = useMessages(messages);
	// Folding the panel must not reset an outstanding write or lose its refusal.
	const action = useAction(props.manage);
	const { row } = props;
	const title = row.name === "" ? t("portOf", row.port) : row.name;
	return (
		<ProgressiveDisclosure.Root>
			<RowList>
				<ValueRow
					label={title}
					description={
						row.name === ""
							? row.public
								? t("publicShort")
								: undefined
							: row.public
								? t("portPublic", row.port)
								: t("portOf", row.port)
					}
					control={
						<ProgressiveDisclosure.Trigger
							data-ports-forward={row.forward}
							aria-label={t("detailsOf", title)}
							render={<Button hierarchy="tertiary" />}
						>
							{t("details")}
						</ProgressiveDisclosure.Trigger>
					}
				/>
			</RowList>
			<ProgressiveDisclosure.Panel data-ports-inline={row.forward}>
				<ForwardDetails {...props} action={action} />
			</ProgressiveDisclosure.Panel>
		</ProgressiveDisclosure.Root>
	);
}

/** The machine stays visible in the detail, also for an unnamed port. */
export function ForwardSheet({
	name,
	onClose,
	...props
}: Detail & { readonly name: string; readonly onClose: () => void }) {
	const { t } = useMessages(messages);
	const { row } = props;
	const action = useAction(props.manage);
	return (
		<RowSheet
			data={{ "data-ports-sheet": row.forward }}
			Icon={SettingsEthernetIcon}
			line={row.name === "" ? name : `${name} · ${t("portOf", row.port)}`}
			onClose={onClose}
			title={row.name === "" ? t("portOf", row.port) : row.name}
		>
			{({ close }) => <ForwardDetails {...props} action={action} close={close} />}
		</RowSheet>
	);
}

function ForwardDetails({
	row,
	machine,
	manage,
	link,
	section,
	action,
	close,
}: Detail & { readonly action: Action; readonly close?: () => void }) {
	const { t } = useMessages(messages);
	const { forward } = row;
	return (
		<Stack align="stretch" gap="xxSmall">
			<RowNote>
				<OpenedBy opened={row.opened} />
			</RowNote>
			{link === undefined ? null : (
				<RowList>
					<ValueRow data={{ "data-ports-state": "" }} label={t("state")} value={t(stateOf(row, link))} />
					<Address label={t("ownAddress")} url={row.url} which="owner" />
				</RowList>
			)}
			{link === undefined ? null : <RowNote>{t("ownHint")}</RowNote>}
			{link === undefined ? null : <SharePart link={link} machine={machine} manage={manage} row={row} />}
			<RowList>
				{link === undefined ? (
					<>
						<Address label={t("address")} url={row.url} which="owner" />
						{row.public ? <Address label={t("publicAddress")} url={row.publicUrl} which="public" /> : null}
						<SwitchRow
							checked={row.public}
							data={{ "data-ports-public-switch": forward }}
							description={t("publicHint")}
							disabled={action.pending}
							label={t("publicLabel")}
							onChange={
								manage === undefined
									? undefined
									: (on) => action.run((ctx) => manage.setPublic({ machine, forward, public: on }, ctx))
							}
						/>
					</>
				) : null}
				{manage === undefined ? null : (
					<ActionRow
						danger
						data={{ "data-ports-close": forward }}
						disabled={action.pending}
						label={t("closeForward")}
						onChoose={async () => {
							const closed = await action.run((ctx) => manage.close({ machine, forward }, ctx));
							if (closed.kind !== "done") return;
							close?.();
							// The opener goes with the forward. Let the sheet return focus first and never replace a new choice.
							requestAnimationFrame(() => {
								const group = section.current;
								if (group === null) return;
								const { activeElement, body } = document;
								// The page frame can focus its own main outside the coding app's main.
								const onMain = activeElement?.matches("main") && activeElement.contains(group);
								if (activeElement !== body && !onMain) return;
								group.querySelector<HTMLElement>("[data-ports-forward], [data-ports-forward-port]")?.focus();
							});
						}}
					/>
				)}
			</RowList>
			<ErrorLine text={action.error} />
			{manage === undefined ? null : <RowNote>{t("closeHint")}</RowNote>}
		</Stack>
	);
}
