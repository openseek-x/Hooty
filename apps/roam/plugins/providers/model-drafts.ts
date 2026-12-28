// Local suggestions and the editable subset of a compatible model. In particular, never copy a reference's route.
import type { InputOf } from "@earendil-works/pi-roam/v1";
import type { CompatibleApi, CompatibleKind, ModelFields, ProviderConfigView } from "./contract.ts";
import type { Candidate, ReferenceModel } from "./discovery.ts";
import { NO_NUMBERS, type NumberField, parsedNumbers } from "./model-numbers.ts";

export type SelectionModel = NonNullable<InputOf<typeof CompatibleKind>["models"]>[number];
export type Changes = Partial<
	Record<NumberField | "name", string> & { reasoning: boolean; images: boolean; api: CompatibleApi | "" }
>;
type Hint = Partial<Omit<Candidate, "id">>;

/** Prefer exact IDs on the requested protocol. Conflicting limits for a shared ID are not portable. */
export function modelLibrary(models: readonly ReferenceModel[]) {
	const byId = new Map<string, ReferenceModel[]>();
	for (const model of models) {
		const list = byId.get(model.id);
		if (list) list.push(model);
		else byId.set(model.id, [model]);
	}
	return (id: string, api: string | undefined): Hint => {
		const slash = id.indexOf("/");
		const matches =
			byId.get(id) ??
			(slash > 0 ? byId.get(id.slice(slash + 1))?.filter((row) => row.provider === id.slice(0, slash)) : undefined);
		if (!matches) return {};
		const same = matches.filter((row) => row.api === api);
		const choices = same.length ? same : matches;
		const agreed = <K extends keyof Hint>(field: K) =>
			choices.every((row) => row[field] === choices[0]![field]) ? choices[0]?.[field] : undefined;
		return {
			name: agreed("name"),
			contextWindow: agreed("contextWindow"),
			maxTokens: agreed("maxTokens"),
			reasoning: agreed("reasoning"),
			images: agreed("images"),
		};
	};
}

export function suggestion(model: Candidate, reference: Hint): SelectionModel {
	const name = model.name ?? reference.name;
	const contextWindow = model.contextWindow ?? reference.contextWindow;
	const maxTokens = model.maxTokens ?? reference.maxTokens;
	return {
		id: model.id,
		...(name && name !== model.id ? { name } : {}),
		...(contextWindow ? { contextWindow } : {}),
		...(maxTokens ? { maxTokens } : {}),
		reasoning: model.reasoning ?? reference.reasoning ?? false,
		...((model.images ?? reference.images) ? { input: ["text", "image"] } : {}),
	};
}

export function fieldSource(field: keyof Hint, changes: Changes, model: Candidate, reference: Hint) {
	if (changes[field] !== undefined) return "manualValue";
	if (model[field] !== undefined) return "endpointValue";
	return reference[field] === undefined ? "defaultSource" : "libraryValue";
}

export const PRICES = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** The inputs are strings while editing so an invalid number can be fixed in place. */
export function draftValues(model: SelectionModel, changes: Changes) {
	const numbers = { ...NO_NUMBERS };
	for (const field of PRICES) numbers[field] = changes[field] ?? String(model.cost?.[field] ?? "");
	for (const field of ["contextWindow", "maxTokens"] as const)
		numbers[field] = changes[field] ?? String(model[field] ?? "");
	const name = changes.name ?? model.name ?? "";
	const reasoning = changes.reasoning ?? model.reasoning ?? false;
	const images = changes.images ?? model.input?.includes("image") ?? false;
	const api = changes.api ?? model.api ?? "";
	const parsed = parsedNumbers(numbers);
	const priced = PRICES.some((field) => parsed?.[field] !== undefined);
	const definition: SelectionModel | undefined =
		parsed === undefined
			? undefined
			: {
					id: model.id,
					reasoning,
					...(name.trim() ? { name: name.trim() } : {}),
					...(api ? { api } : {}),
					...(images ? { input: ["text", "image"] } : {}),
					...(parsed.contextWindow === undefined ? {} : { contextWindow: parsed.contextWindow }),
					...(parsed.maxTokens === undefined ? {} : { maxTokens: parsed.maxTokens }),
					...(priced
						? {
								cost: {
									input: parsed.input ?? 0,
									output: parsed.output ?? 0,
									cacheRead: parsed.cacheRead ?? 0,
									cacheWrite: parsed.cacheWrite ?? 0,
								},
							}
						: {}),
				};
	return { name, reasoning, images, api, numbers, definition };
}

/** Settings starts from the effective values. Only an explicitly set API is an override. */
export function editableModel(config: ProviderConfigView, id: string, fields: ModelFields): SelectionModel {
	const raw = config.models.find((model) => model.id === id)!;
	const { name, reasoning, contextWindow, maxTokens, input, cost } = fields;
	// The server has validated the model and composed its cost. Only the four base prices are editable.
	return {
		id,
		name,
		reasoning,
		contextWindow,
		maxTokens,
		api: raw.api as CompatibleApi | undefined,
		input: input.includes("image") ? ["text", "image"] : ["text"],
		cost: cost as SelectionModel["cost"],
	};
}

/** Write only edited fields, in the layer that controls each. Preserve model headers, custom settings and cost tiers. */
export function editedEntry(config: ProviderConfigView, model: SelectionModel, changes: Changes) {
	const id = model.id;
	const raw = { ...config.models.find((row) => row.id === id)! };
	const overrides = { ...config.modelOverrides };
	const override = { ...(Object.hasOwn(overrides, id) ? overrides[id] : {}) };
	for (const field of ["name", "contextWindow", "maxTokens", "reasoning", "input", "api"] as const) {
		if (changes[field === "input" ? "images" : field] === undefined) continue;
		const layer = Object.hasOwn(override, field) ? override : raw;
		if (field === "input") layer.input = model.input ?? ["text"];
		else if (model[field] === undefined) delete layer[field];
		else layer[field] = model[field];
	}
	const baseCost = raw.cost as Record<string, unknown> | undefined;
	const overrideCost = override.cost as Record<string, unknown> | undefined;
	for (const field of PRICES) {
		if (changes[field] === undefined) continue;
		const layer = overrideCost && Object.hasOwn(overrideCost, field) ? override : raw;
		layer.cost = {
			...(layer === raw && !baseCost ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : {}),
			...(layer.cost as object),
			[field]: model.cost?.[field] ?? 0,
		};
	}
	if (Object.hasOwn(overrides, id)) overrides[id] = override;
	return entryOfView({
		...config,
		models: config.models.map((row) => (row.id === id ? raw : row)),
		modelOverrides: overrides,
	});
}

/** Configuration `config` as pi's provider entry, without the key and the provider's headers. */
export function entryOfView(config: ProviderConfigView): Record<string, unknown> {
	return {
		...config.connection,
		...(config.models.length > 0 ? { models: config.models } : {}),
		...(Object.keys(config.modelOverrides).length > 0 ? { modelOverrides: config.modelOverrides } : {}),
	};
}
