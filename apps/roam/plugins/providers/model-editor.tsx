// One editor for manual IDs, selected models and the custom model already in Settings.
import { Button, Collapsible, Stack } from "@earendil-works/elanor-react";
import {
	ActionRow,
	CheckRow,
	InputRow,
	PickRow,
	RowList,
	RowNote,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { COMPATIBLE_APIS, type CompatibleApi } from "./contract.ts";
import { DirectoryList } from "./directory-list.tsx";
import type { Candidate, ReferenceModel } from "./discovery.ts";
import { messages } from "./messages.ts";
import {
	type Changes,
	draftValues,
	fieldSource,
	type modelLibrary,
	type SelectionModel,
	suggestion,
} from "./model-drafts.ts";

export type Choice = { model: SelectionModel; changes?: Changes; reference?: ReferenceModel };
type Editor =
	| { kind: "saved"; model: SelectionModel }
	| {
			kind: "draft";
			api: string | undefined;
			library: readonly ReferenceModel[];
			lookup: ReturnType<typeof modelLibrary>;
			candidate?: Candidate;
			choice?: Choice;
			taken: ReadonlySet<string>;
	  };

export function ModelEditor({
	editor,
	onSave,
}: {
	readonly editor: Editor;
	readonly onSave: (choice: Choice & { changes: Changes }) => void;
}) {
	const { t } = useMessages(messages);
	const draft = editor.kind === "draft" ? editor : undefined;
	const [typed, setTyped] = useState("");
	const [changes, setChanges] = useState<Changes>(draft?.choice?.changes ?? {});
	const [reference, setReference] = useState(draft?.choice?.reference);
	const [choosing, setChoosing] = useState(false);
	const candidate = draft?.candidate ?? { id: typed.trim() };
	const inherited = reference ?? draft?.lookup(candidate.id, changes.api || draft.api) ?? {};
	const base = editor.kind === "saved" ? editor.model : suggestion(candidate, inherited);
	const source = (field: Parameters<typeof fieldSource>[0]) =>
		editor.kind === "saved" ? undefined : t(fieldSource(field, changes, candidate, inherited));
	const { numbers, name, api, reasoning, images, definition } = draftValues(base, changes);
	const duplicate = draft && !draft.choice && draft.taken.has(candidate.id);
	const change = (patch: Changes) => setChanges((current) => ({ ...current, ...patch }));
	const save = () => {
		if (definition && !duplicate && definition.id) onSave({ model: definition, changes, reference });
	};
	if (draft && choosing)
		return (
			<Stack gap="small" align="stretch">
				<RowList>
					<ActionRow label={t("backToModels")} onChoose={() => setChoosing(false)} />
				</RowList>
				<DirectoryList
					models={draft.library}
					render={(model) => (
						<ValueRow
							key={`${model.provider}/${model.id}`}
							label={model.id}
							description={`${model.provider} · ${model.name}`}
							data={{ "data-providers-reference": `${model.provider}/${model.id}` }}
							onChoose={() => {
								setReference(model);
								setChoosing(false);
							}}
						/>
					)}
				/>
			</Stack>
		);
	return (
		<Stack align="stretch" gap="small">
			<RowList>
				{draft && !draft.candidate ? (
					<InputRow
						data={{ "data-providers-new-model-id": "" }}
						label={t("fieldId")}
						value={typed}
						onChange={setTyped}
						onSubmit={save}
					/>
				) : (
					<ValueRow label={t("fieldId")} value={base.id} />
				)}
				{base.id && !duplicate ? (
					<>
						{" "}
						{draft && draft.library.length > 0 ? (
							<ValueRow
								data={{ "data-providers-reference-open": "" }}
								label={t("referenceModel")}
								value={reference?.id}
								onChoose={() => setChoosing(true)}
							/>
						) : null}
						{reference ? <ActionRow label={t("reset")} onChoose={() => setReference(undefined)} /> : null}
						<InputRow
							data={{ "data-providers-new-model-name": "" }}
							label={t("fieldName")}
							description={source("name")}
							value={name}
							placeholder={base.id}
							onChange={(name) => change({ name })}
						/>
						{(["contextWindow", "maxTokens"] as const).map((field) => (
							<InputRow
								key={field}
								data={{ "data-providers-new-model-number": field }}
								label={t(field === "contextWindow" ? "fieldContextWindow" : "fieldMaxTokens")}
								description={source(field)}
								value={numbers[field]}
								placeholder={field === "contextWindow" ? "128000" : "16384"}
								onChange={(value) => change({ [field]: value })}
							/>
						))}
						<CheckRow
							data={{ "data-providers-edit-reasoning": "" }}
							label={t("fieldReasoning")}
							description={source("reasoning")}
							checked={reasoning}
							onChange={(reasoning) => change({ reasoning })}
						/>
						<CheckRow
							data={{ "data-providers-edit-images": "" }}
							label={t("fieldImages")}
							description={source("images")}
							checked={images}
							onChange={(images) => change({ images })}
						/>
					</>
				) : null}
			</RowList>
			{base.id && !duplicate ? (
				<Collapsible.Root>
					<Collapsible.Trigger render={<Button hierarchy="tertiary" />}>{t("advanced")}</Collapsible.Trigger>
					<Collapsible.Panel>
						<RowList>
							<PickRow<CompatibleApi | "">
								label={t("api")}
								presentation="dropdown"
								value={api}
								data={{ "data-providers-new-model-api": api }}
								options={[
									{ value: "", label: t("apiInherited") },
									...COMPATIBLE_APIS.map((value) => ({ value, label: value })),
								]}
								onPick={(api) => change({ api })}
							/>
						</RowList>
						<RowNote>{t("pricesHint")}</RowNote>
						<RowList>
							{(
								[
									["input", "priceInput"],
									["output", "priceOutput"],
									["cacheRead", "priceCacheRead"],
									["cacheWrite", "priceCacheWrite"],
								] as const
							).map(([field, label]) => (
								<InputRow
									key={field}
									data={{ "data-providers-new-model-number": field }}
									label={t(label)}
									value={numbers[field]}
									onChange={(value) => change({ [field]: value })}
								/>
							))}
						</RowList>
					</Collapsible.Panel>
				</Collapsible.Root>
			) : null}
			{duplicate ? <RowNote>{t("alreadyAdded")}</RowNote> : null}
			{definition === undefined ? <RowNote>{t("checkNumbers")}</RowNote> : null}
			<Stack align="end">
				<Button data-providers-new-model-add="" disabled={!definition?.id || duplicate} onClick={save}>
					{t(draft && !draft.choice ? "addModel" : "save")}
				</Button>
			</Stack>
		</Stack>
	);
}
