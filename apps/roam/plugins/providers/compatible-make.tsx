// The key goes only to the person's draft. The make frame receives a sign-in handle and the selected definitions.
import { Button, Stack } from "@earendil-works/elanor-react";
import type { InputOf } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	type MakeProps,
	PickRow,
	RowList,
	RowNote,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { isHttpAddress } from "./check-config.ts";
import { COMPATIBLE_APIS, type CompatibleApi, type CompatibleKind } from "./contract.ts";
import { type Candidate, Discovery } from "./discovery.ts";
import { messages } from "./messages.ts";
import { DiscoveryStatus, EMPTY_SELECTION, LIBRARY, ModelSelection, type Selection } from "./model-selection.tsx";

type Draft =
	| { kind: "key"; key: string }
	| { kind: "prepared"; attempt: AttemptId; models: Candidate[]; selection: Selection; later: boolean };
const NONE = new Set<string>();
const NO_READ = [] as const;

export function CompatibleMake({ workspace, onState, blocked, prefill }: MakeProps<InputOf<typeof CompatibleKind>>) {
	const { t } = useMessages(messages);
	const [address, setAddress] = useState(prefill?.connection?.baseUrl ?? "");
	const [api, setApi] = useState<CompatibleApi>(prefill?.connection?.api ?? COMPATIBLE_APIS[0]);
	const [draft, setDraft] = useState<Draft>({ kind: "key", key: "" });
	const hold = useHeld(Discovery, { workspace, provider: "" }, draft.kind === "prepared" ? LIBRARY : NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const baseUrl = address.trim();
	const host = isHttpAddress(baseUrl) ? new URL(baseUrl).host : undefined;
	const reset = () => setDraft({ kind: "key", key: "" });
	const prepare = async (list: boolean) => {
		if (!held || draft.kind !== "key" || !host || !draft.key.trim()) return;
		const done = await action.run((ctx) => held.plain.prepare({ api, baseUrl, key: draft.key.trim(), list }, ctx));
		if (done.kind === "done")
			setDraft({
				kind: "prepared",
				...done.value,
				later: false,
				selection: list ? EMPTY_SELECTION : { ...EMPTY_SELECTION, view: { kind: "manual" } },
			});
	};
	useMakeState(onState, () => {
		if (!host) return { kind: "missing", line: t("checkAddress") };
		if (action.pending || (!held && draft.kind === "prepared")) return { kind: "waiting", name: host };
		if (draft.kind === "key") return { kind: "missing", line: t("finishSignIn"), name: host };
		const models = [...draft.selection.choices.values()].map((choice) => choice.model);
		if (!draft.later && (!models.length || draft.selection.view.kind !== "list"))
			return { kind: "missing", line: t("chooseModels"), name: host };
		return { kind: "ready", input: { connection: { api, baseUrl }, attempt: draft.attempt, models }, name: host };
	}, [api, baseUrl, host, draft, held, action.pending, t]);
	return (
		<Stack
			align="stretch"
			gap="small"
			data-providers-compatible-make={blocked ? "blocked" : ""}
			inert={blocked || action.pending}
		>
			<RowList>
				<InputRow
					data={{ "data-providers-make-address": "" }}
					label={t("address")}
					onChange={(value) => {
						setAddress(value);
						if (draft.kind === "prepared") reset();
					}}
					placeholder={
						api === "google-generative-ai"
							? "https://generativelanguage.googleapis.com/v1beta"
							: api === "anthropic-messages"
								? "https://api.anthropic.com"
								: "http://localhost:11434/v1"
					}
					value={address}
				/>
				<PickRow
					data={{ "data-providers-make-api": api }}
					label={t("api")}
					onPick={(value: CompatibleApi) => {
						setApi(value);
						if (draft.kind === "prepared") reset();
					}}
					presentation="dropdown"
					options={COMPATIBLE_APIS.map((value) => ({ value, label: value }))}
					value={api}
				/>
				{draft.kind === "key" ? (
					<InputRow
						data={{ "data-providers-make-key": "" }}
						label={t("compatibleKey")}
						secret
						description={t("anyKeyHint")}
						value={draft.key}
						onChange={(key) => setDraft({ kind: "key", key })}
					/>
				) : (
					<ActionRow label={t("changeKey")} onChoose={reset} />
				)}
			</RowList>
			<DiscoveryStatus hold={hold} />
			{draft.kind === "key" ? (
				<>
					{api === "mistral-conversations" ? null : (
						<Button
							data-providers-fetch=""
							disabled={!host || !held || !draft.key.trim()}
							pending={action.pending}
							onClick={() => void prepare(true)}
						>
							{t("fetchModels")}
						</Button>
					)}
					<Button
						hierarchy="secondary"
						disabled={!host || !held || !draft.key.trim()}
						onClick={() => void prepare(false)}
					>
						{t("manualModel")}
					</Button>
					<ErrorLine text={action.error} />
				</>
			) : held && "library" in held.data ? (
				<>
					{draft.selection.choices.size ? (
						<RowNote>{t("selectedModels", draft.selection.choices.size)}</RowNote>
					) : null}
					{draft.later ? (
						<RowList>
							<ActionRow label={t("addModel")} onChoose={() => setDraft({ ...draft, later: false })} />
						</RowList>
					) : (
						<>
							<ModelSelection
								api={api}
								library={held.data.library}
								candidates={draft.models}
								existing={NONE}
								value={draft.selection}
								onChange={(selection) => setDraft({ ...draft, selection })}
							/>
							{draft.selection.choices.size === 0 ? (
								<Button hierarchy="tertiary" onClick={() => setDraft({ ...draft, later: true })}>
									{t("addLater")}
								</Button>
							) : null}
						</>
					)}
				</>
			) : null}
		</Stack>
	);
}
