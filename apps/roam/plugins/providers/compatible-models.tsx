// Freeze the configuration shown when the sheet opened. One revision-checked write saves the whole selection.
import { Button, Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type Owned, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { ConfigAccess } from "./config-sheets.tsx";
import type { ModelFields, ProviderConfigView, ProviderId } from "./contract.ts";
import { type Candidate, Discovery } from "./discovery.ts";
import { messages } from "./messages.ts";
import { editableModel, editedEntry, entryOfView, type SelectionModel } from "./model-drafts.ts";
import { ModelEditor } from "./model-editor.tsx";
import { DiscoveryStatus, EMPTY_SELECTION, LIBRARY, ModelSelection, type Selection } from "./model-selection.tsx";

export type Endpoint = { workspace: WorkspaceId; provider: ProviderId; config: ProviderConfigView };
type Props = {
	readonly endpoint: Endpoint;
	readonly change: Owned & Pick<ConfigAccess, "replaceConfig">;
	readonly onDone: () => void;
};

function useSave({ endpoint, change, onDone }: Props) {
	const [config] = useState(endpoint.config);
	const action = useAction(change);
	const save = async (entry: Record<string, unknown>) => {
		const done = await action.run((ctx) => change.replaceConfig({ config: entry, revision: config.revision }, ctx));
		if (done.kind === "done") onDone();
	};
	return { config, action, save };
}

export function EditCompatibleModel(props: Props & { readonly id: string; readonly fields: ModelFields }) {
	const { config, action, save } = useSave(props);
	const [model] = useState(() => editableModel(config, props.id, props.fields));
	return (
		<Stack align="stretch" gap="small" inert={action.pending}>
			<ModelEditor
				editor={{ kind: "saved", model }}
				onSave={({ model, changes }) => void save(editedEntry(config, model, changes))}
			/>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

export function AddCompatibleModels(props: Props) {
	const { t } = useMessages(messages);
	const { workspace, provider } = props.endpoint;
	const { config, action, save } = useSave(props);
	const { api, baseUrl } = config.connection;
	const hold = useHeld(Discovery, { workspace, provider }, LIBRARY);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const listing = useAction(held);
	const [models, setModels] = useState<Candidate[]>();
	const [selection, setSelection] = useState<Selection>({ ...EMPTY_SELECTION, view: { kind: "manual" } });
	const [existing] = useState(() => new Set(config.models.map(({ id }) => String(id))));
	const list = async () => {
		if (!held) return;
		const done = await listing.run((ctx) => held.plain.discover({ revision: config.revision }, ctx));
		if (done.kind === "done") {
			setModels(done.value);
			setSelection(EMPTY_SELECTION);
		}
	};
	const add = (models: SelectionModel[]) =>
		void save({ ...entryOfView(config), models: [...config.models, ...models] });
	if (!held) return <DiscoveryStatus hold={hold} />;
	return (
		<Stack align="stretch" gap="small" inert={listing.pending || action.pending}>
			{models === undefined && api && baseUrl && api !== "mistral-conversations" ? (
				<Button data-providers-fetch="" onClick={() => void list()} pending={listing.pending}>
					{t("fetchModels")}
				</Button>
			) : null}
			<ErrorLine text={listing.error} />
			{selection.choices.size && selection.view.kind === "list" ? (
				<Button
					data-providers-batch-add=""
					pending={action.pending}
					onClick={() => add([...selection.choices.values()].map(({ model }) => model))}
				>
					{t("addModels", selection.choices.size)}
				</Button>
			) : null}
			<ErrorLine text={action.error} />
			<ModelSelection
				api={api}
				existing={existing}
				library={held.data.library}
				candidates={models ?? []}
				value={selection}
				onChange={setSelection}
				onManual={models === undefined ? ({ model }) => add([model]) : undefined}
			/>
		</Stack>
	);
}
