// Drafts are private to the current person. A saved key can only go to the address the store resolved for it.
import {
	type Admission,
	allow,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { callerKey, callerOfPrincipal, givesTo, loadProvider, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { isHttpAddress } from "./check-config.ts";
import { CompatibleKind } from "./contract.ts";
import { discoverModels } from "./discover-models.ts";
import { Discovery, type ReferenceModel } from "./discovery.ts";
import { BUILT_IN_PROVIDERS } from "./kinds.ts";
import { messages } from "./messages.ts";
import { ModelProviderStore, ProviderSetup } from "./own.server.ts";
import { isCompatibleApi } from "./own.ts";

/** Shipped chat models only. No credentials, live catalog reads or provider-specific request settings. */
async function shippedModels(): Promise<ReferenceModel[]> {
	const lists = await Promise.all(
		BUILT_IN_PROVIDERS.map(async ({ providerType }) => {
			const provider = await loadProvider(providerType);
			if (!provider) throw new Error(`providers: missing built-in provider ${providerType}`);
			return provider.getModels().map(({ id, name, api, contextWindow, maxTokens, reasoning, input }) => ({
				provider: providerType,
				id,
				name,
				api,
				contextWindow,
				maxTokens,
				reasoning,
				images: input.includes("image"),
			}));
		}),
	);
	return lists.flat();
}

const ALLOWED: Admission<Record<never, never>> = allow({});
const REFUSED = deny("providers: may not list compatible models", messages.message("notConfigurable"));

type Answer = { readonly kind: string; readonly makes?: readonly string[]; readonly ticks: readonly string[] };

function permitted(making: boolean, answer: Answer | undefined | null): boolean {
	return making
		? answer?.makes?.includes(CompatibleKind.name) === true
		: answer?.kind === CompatibleKind.name && answer.ticks.includes("configure");
}

export function serveDiscovery(host: FacetHost<PiRoamPrincipal>): void {
	// Shared by drafts in this facet, loaded only on the first editor.
	let library: Promise<ReferenceModel[]> | undefined;
	host.serve(
		Discovery,
		({ workspace, provider }, principal, _admitted, self) => {
			const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
			const check = async (making: boolean, ctx: Ctx<PiRoamPrincipal>) => {
				const answer = await (await ctx.get(Things, {})).answerOf(
					{ workspace, thing: provider || workspace, callerKey: callerKey(principal) },
					ctx,
				);
				if (making !== (provider === "") || !permitted(making, answer)) {
					throw forbidden("providers: may not list compatible models", {
						message: messages.message("notConfigurable"),
					});
				}
			};
			return {
				library: self.follow(async () => {
					library ??= shippedModels();
					return { value: await library, detach: () => {} };
				}),
				prepare: async ({ api, baseUrl, key, list }, ctx) => {
					await check(true, ctx);
					if (!isHttpAddress(baseUrl))
						throw invalid("args", "providers: bad address", { message: messages.message("checkAddress") });
					const models = list ? await discoverModels(api, baseUrl, { apiKey: key }, ctx) : [];
					const signIns = await ctx.get(CredentialSignIns, { person });
					const attempt = await signIns.hold(
						{ flow: flowOf(CompatibleKind), credential: { type: "api_key", key } },
						ctx,
					);
					return { attempt, models };
				},
				discover: async ({ revision }, ctx) => {
					await check(false, ctx);
					if (provider === "") throw invalid("args", "providers: no saved endpoint");
					const setup = (await ctx.get(ProviderSetup, { provider })).setup;
					const current = () => {
						const now = setup.value;
						if (now.kind !== "app" || now.revision !== revision) {
							throw invalid("args", "providers: changed endpoint", {
								message: messages.message("changedMeanwhile"),
							});
						}
						return now.config.connection;
					};
					const { api, baseUrl } = current();
					if (typeof api !== "string" || !isCompatibleApi(api) || typeof baseUrl !== "string") {
						throw invalid("args", "providers: incomplete connection", {
							message: messages.message("checkNoAddress"),
						});
					}
					const { auth, destination } = await (await ctx.get(ModelProviderStore, {})).catalogAuth(
						{ provider },
						ctx,
					);
					if (destination !== baseUrl)
						throw invalid("args", "providers: changed address", { message: messages.message("addressChanged") });
					await check(false, ctx);
					current();
					const models = await discoverModels(api, baseUrl, auth.auth, ctx);
					current();
					return models;
				},
			};
		},
		{
			untraced: true,
			admit: ({ workspace, provider }, principal, self) => {
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "person") return constant(REFUSED);
				const key = provider || workspace;
				return self.derive([givesTo(self, workspace, caller)], ([answers]) =>
					Object.hasOwn(answers, key) && permitted(provider === "", answers[key]) ? ALLOWED : REFUSED,
				);
			},
		},
	);
}
