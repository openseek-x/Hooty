// The preview is local to a single form. Selecting never writes to a provider.
import { Stack } from "@earendil-works/elanor-react";
import { formatNumber } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	CheckRow,
	ErrorLine,
	type Hold,
	RowList,
	RowNote,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { Fragment, useMemo } from "react";
import { DirectoryList } from "./directory-list.tsx";
import type { Candidate, Discovery, ReferenceModel } from "./discovery.ts";
import { messages } from "./messages.ts";
import { modelLibrary, suggestion } from "./model-drafts.ts";
import { type Choice, ModelEditor } from "./model-editor.tsx";

export const LIBRARY = ["library"] as const;
export function DiscoveryStatus({ hold }: { readonly hold: Hold<typeof Discovery, typeof LIBRARY | readonly []> }) {
	const { t } = useMessages(messages);
	switch (hold.kind) {
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "unavailable":
			return <ErrorLine text={hold.why ?? t("notConfigurable")} />;
		case "loading":
			return <RowNote>{t("loading")}</RowNote>;
		case "ready":
			return null;
	}
}

type View = { kind: "list" } | { kind: "manual" } | { kind: "edit"; candidate: Candidate };
export type Selection = { choices: ReadonlyMap<string, Choice>; view: View };
export const EMPTY_SELECTION: Selection = { choices: new Map(), view: { kind: "list" } };

export function ModelSelection({
	api,
	library,
	candidates,
	existing,
	value,
	onChange,
	onManual,
}: {
	readonly api: string | undefined;
	readonly library: readonly ReferenceModel[];
	readonly candidates: readonly Candidate[];
	readonly existing: ReadonlySet<string>;
	readonly value: Selection;
	readonly onChange: (next: Selection) => void;
	readonly onManual?: (choice: Choice) => void;
}) {
	const { t } = useMessages(messages);
	const lookup = useMemo(() => modelLibrary(library), [library]);
	const { view, choices } = value;
	const show = (view: View) => onChange({ choices, view });
	const select = (id: string, choice?: Choice) => {
		const next = new Map(choices);
		if (choice) next.set(id, choice);
		else next.delete(id);
		onChange({ choices: next, view: { kind: "list" } });
	};
	const rows = useMemo(() => {
		const ids = new Set(candidates.map((item) => item.id));
		const manual = [...choices.keys()].filter((id) => !ids.has(id)).map((id) => ({ id }));
		return manual.length ? [...manual, ...candidates] : candidates;
	}, [candidates, choices]);
	if (view.kind !== "list") {
		const candidate = view.kind === "edit" ? view.candidate : undefined;
		return (
			<Stack gap="small" align="stretch">
				{onManual ? null : (
					<RowList>
						<ActionRow label={t("backToModels")} onChoose={() => show({ kind: "list" })} />
					</RowList>
				)}
				<ModelEditor
					editor={{
						kind: "draft",
						api,
						library,
						lookup,
						candidate,
						choice: candidate && choices.get(candidate.id),
						taken: new Set([...existing, ...choices.keys()]),
					}}
					onSave={onManual ?? ((choice) => select(choice.model.id, choice))}
				/>
			</Stack>
		);
	}
	return (
		<Stack gap="small" align="stretch">
			<RowList>
				<ActionRow
					data={{ "data-providers-manual": "" }}
					label={t("manualModel")}
					onChoose={() => show({ kind: "manual" })}
				/>
			</RowList>
			{rows.length === 0 ? (
				<RowNote>{t("discoveryEmpty")}</RowNote>
			) : (
				<>
					<RowNote>{t("modelDefaults")}</RowNote>
					<DirectoryList<Candidate>
						models={rows}
						render={(candidate) => {
							const { id } = candidate;
							const selected = choices.get(id);
							const model = selected?.model ?? suggestion(candidate, lookup(id, api));
							const added = existing.has(id);
							const details = [
								model.name,
								model.contextWindow
									? `${t("fieldContextWindow")} ${formatNumber(model.contextWindow)}`
									: t("defaultSource"),
								model.maxTokens ? `${t("fieldMaxTokens")} ${formatNumber(model.maxTokens)}` : undefined,
								model.reasoning ? t("fieldReasoning") : undefined,
								model.input?.includes("image") ? t("fieldImages") : undefined,
							]
								.filter(Boolean)
								.join(" · ");
							return (
								<Fragment key={id}>
									<CheckRow
										label={id}
										description={added ? t("alreadyAdded") : details}
										checked={added || !!selected}
										disabled={added}
										data={{ "data-providers-candidate": id }}
										onChange={(checked) => select(id, checked ? { model } : undefined)}
									/>
									{selected ? (
										<ActionRow
											label={t("editModel")}
											data={{ "data-providers-adjust": id }}
											onChoose={() => show({ kind: "edit", candidate })}
										/>
									) : null}
								</Fragment>
							);
						}}
					/>
				</>
			)}
		</Stack>
	);
}
