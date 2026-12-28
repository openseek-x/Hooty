// Directory adapters see only a loopback stand-in; no real provider or credentials.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, isChordError } from "@earendil-works/pi-roam/v1";
import { NO_CONFIG, type ProviderConfigView } from "../contract.ts";
import { discoverModels } from "../discover-models.ts";
import { editedEntry, modelLibrary, suggestion } from "../model-drafts.ts";
import { type CatalogStandIn, catalogStandIn } from "./catalog-stand-in.ts";

const auth = { apiKey: "sk-local", headers: { "X-Team": "private-team" } };
let server: CatalogStandIn;
before(async () => {
	server = await catalogStandIn();
});
after(() => server.close());

describe("compatible model directories", () => {
	for (const api of ["openai-completions", "openai-responses"] as const) {
		it(`${api} keeps proxy paths, excludes non-chat models and accepts partial limits`, async () => {
			server.answer = () => ({
				status: 200,
				body: {
					data: [
						{ id: "mine", max_model_len: 4096, max_tokens: -1, reasoning: false },
						{ id: "mine" },
						{
							id: "vendor/chat",
							context_length: 50000,
							top_provider: { max_completion_tokens: 1200 },
							architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
							supported_parameters: ["reasoning"],
						},
						{ id: "speech", architecture: { output_modalities: ["audio"] } },
						{ id: "text-embedding-3-small" },
						{ id: "gpt-image-1" },
						{
							id: "alias",
							baseUrl: "http://other.example",
							headers: { unsafe: "true" },
							cost: { input: 2, output: 4 },
						},
					],
				},
			});
			assert.deepEqual(await discoverModels(api, `${server.origin}/team/v1/?org=a`, auth, context), [
				{ id: "mine", contextWindow: 4096, reasoning: false },
				{ id: "vendor/chat", contextWindow: 50000, maxTokens: 1200, reasoning: true, images: true },
				{ id: "alias" },
			]);
			const { url, headers } = server.requests.at(-1)!;
			assert.equal(url.pathname + url.search, "/team/v1/models?org=a");
			assert.equal(headers.authorization, "Bearer sk-local");
			assert.equal(headers["x-team"], "private-team");
		});
	}

	it("reads Anthropic capabilities and pages on the configured host", async () => {
		server.answer = ({ url }) => ({
			status: 200,
			body: url.searchParams.has("after_id")
				? { data: [{ id: "second" }] }
				: {
						data: [
							{
								id: "first",
								display_name: "First",
								max_input_tokens: 100000,
								max_tokens: 4096,
								capabilities: { thinking: { supported: false }, image_input: { supported: true } },
							},
						],
						has_more: true,
						last_id: "first",
					},
		});
		for (const base of [server.origin, `${server.origin}/v1/`]) {
			assert.deepEqual(await discoverModels("anthropic-messages", base, auth, context), [
				{ id: "first", name: "First", contextWindow: 100000, maxTokens: 4096, reasoning: false, images: true },
				{ id: "second" },
			]);
			const { url, headers } = server.requests.at(-1)!;
			assert.equal(url.pathname + url.search, "/v1/models?after_id=first");
			assert.equal(headers["x-api-key"], auth.apiKey);
			assert.equal(headers.authorization, undefined);
			assert.equal(headers["anthropic-version"], "2023-06-01");
		}
	});

	it("uses Bearer for all pages when an Anthropic gateway requires it for its directory", async () => {
		server.requests.length = 0;
		server.answer = ({ headers, url }) => {
			if (!headers.authorization) return { status: 401, body: { error: "missing token" } };
			return {
				status: 200,
				body: url.searchParams.has("after_id")
					? { data: [{ id: "second" }] }
					: { data: [{ id: "first" }], has_more: true, last_id: "first" },
			};
		};
		const models = await discoverModels("anthropic-messages", `${server.origin}/v1?team=a`, auth, context);
		assert.deepEqual(models, [{ id: "first" }, { id: "second" }]);
		assert.deepEqual(
			server.requests.map(({ url, headers }) => [
				url.pathname + url.search,
				headers["x-api-key"],
				headers.authorization,
				headers["anthropic-version"],
				headers["x-team"],
			]),
			[
				["/v1/models?team=a", "sk-local", undefined, "2023-06-01", "private-team"],
				["/v1/models?team=a", undefined, "Bearer sk-local", "2023-06-01", "private-team"],
				["/v1/models?team=a&after_id=first", undefined, "Bearer sk-local", "2023-06-01", "private-team"],
			],
			"only the directory's authentication changes",
		);
	});

	it("keeps native Anthropic, Google and OpenAI authentication on a 401", async (t) => {
		const read = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
		await assert.rejects(discoverModels("anthropic-messages", "https://api.anthropic.com", auth, context));
		await assert.rejects(discoverModels("google-generative-ai", server.origin, auth, context));
		await assert.rejects(discoverModels("openai-completions", server.origin, auth, context));
		assert.equal(read.mock.callCount(), 3);
	});

	it("never replaces explicitly configured authentication", async () => {
		server.answer = () => ({ status: 401 });
		const overrides: Record<string, string | null>[] = [
			{ Authorization: "custom" },
			{ AUTHORIZATION: null },
			{ "X-Api-Key": "other" },
			{ "x-api-key": null },
		];
		for (const headers of overrides) {
			server.requests.length = 0;
			await assert.rejects(discoverModels("anthropic-messages", server.origin, { ...auth, headers }, context));
			assert.equal(server.requests.length, 1, "configured authentication is final");
		}
	});

	it("does not switch authentication midway through a directory", async () => {
		server.requests.length = 0;
		server.answer = ({ url }) =>
			url.searchParams.has("after_id")
				? { status: 401 }
				: { status: 200, body: { data: [{ id: "first" }], has_more: true, last_id: "first" } };
		await assert.rejects(discoverModels("anthropic-messages", server.origin, auth, context));
		assert.equal(server.requests.length, 2, "only the first page negotiates authentication");
	});

	it("reports the HTTP status and a safe reason without exposing gateway text, keys or addresses", async () => {
		for (const [status, key] of [
			[401, "discoveryUnauthorized"],
			[403, "discoveryDenied"],
			[429, "discoveryBusy"],
			[502, "discoveryHttp"],
		] as const) {
			server.requests.length = 0;
			server.answer = () => ({ status, body: { error: { message: "unsafe upstream text", ...auth } } });
			await assert.rejects(discoverModels("anthropic-messages", server.origin, auth, context), (error) => {
				assert.ok(isChordError(error, "invalid"));
				assert.equal(error.message, `providers: list models returned HTTP ${status}`);
				assert.deepEqual(error.details, {
					message: { namespace: "pi.providers", key, params: status === 502 ? [502] : [] },
				});
				assert.doesNotMatch(JSON.stringify(error), /unsafe upstream text|sk-local|private-team|127\.0\.0\.1/);
				return true;
			});
			assert.equal(server.requests.length, status === 401 ? 2 : 1);
		}
	});

	it("reads Google limits and thinking, keeping only generateContent models and stripping the resource prefix", async () => {
		server.answer = ({ url }) => ({
			status: 200,
			body: url.searchParams.has("pageToken")
				? { models: [{ name: "models/second", thinking: false }] }
				: {
						models: [
							{
								name: "models/first",
								displayName: "First",
								inputTokenLimit: 32000,
								outputTokenLimit: 8000,
								thinking: true,
								supportedGenerationMethods: ["generateContent"],
							},
							{ name: "models/other", supportedGenerationMethods: ["embedContent"] },
						],
						nextPageToken: "a&b",
					},
		});
		assert.deepEqual(await discoverModels("google-generative-ai", `${server.origin}/v1beta`, auth, context), [
			{ id: "first", name: "First", contextWindow: 32000, maxTokens: 8000, reasoning: true },
			{ id: "second", reasoning: false },
		]);
		const { url, headers } = server.requests.at(-1)!;
		assert.equal(url.pathname + url.search, "/v1beta/models?pageToken=a%26b");
		assert.equal(headers["x-goog-api-key"], auth.apiKey);
		assert.equal(headers.authorization, undefined);
	});

	it("stops on redirects and malformed or repeated pages, and never includes the response or secrets in errors", async () => {
		for (const reply of [
			{ status: 302, headers: { location: `${server.origin}/other` } },
			{ status: 429, body: auth },
			{ status: 403, body: auth },
			{ status: 200, body: "not-json" },
			{ status: 200, body: { data: [{ id: auth.apiKey }] } },
			{ status: 200, body: { data: [{ id: "private-team" }] } },
			{ status: 200, body: { data: [{ id: "one" }], has_more: true, last_id: "one" } },
		]) {
			server.requests.length = 0;
			server.answer = () => reply;
			await assert.rejects(discoverModels("openai-completions", server.origin, auth, context), (error) => {
				assert.ok(isChordError(error, "invalid"));
				assert.doesNotMatch(JSON.stringify(error), /sk-local|private-team|not-json|127\.0\.0\.1/);
				return true;
			});
			if (reply.status === 302)
				assert.equal(server.requests.length, 1, "directory credentials never follow redirects");
			else assert.ok(server.requests.length <= 2);
		}
	});
});

describe("compatible model metadata", () => {
	const first = {
		id: "model",
		name: "Chat",
		api: "openai-completions",
		provider: "vendor",
		reasoning: true,
		images: true,
		contextWindow: 64000,
		maxTokens: 4096,
	};
	it("matches exact and scoped IDs, ignores conflicting limits, and honors false from the endpoint", () => {
		const lookup = modelLibrary([first, { ...first, provider: "other", contextWindow: 32000 }]);
		assert.deepEqual(
			suggestion({ id: "model", reasoning: false, images: false }, lookup("model", first.api)),
			{ id: "model", name: "Chat", maxTokens: 4096, reasoning: false },
			"explicit false beats catalog capabilities",
		);
		assert.deepEqual(suggestion({ id: "alias", contextWindow: 2000 }, first), {
			id: "alias",
			name: "Chat",
			reasoning: true,
			contextWindow: 2000,
			maxTokens: 4096,
			input: ["text", "image"],
		});
		assert.equal(lookup("vendor/model", first.api).contextWindow, 64000);
		assert.equal(lookup("unknown/model", first.api).contextWindow, undefined);
		assert.equal(lookup("model-latest", first.api).maxTokens, undefined);
	});
	it("edits an override and a price without changing the route, other headers, tiers or unedited fields", () => {
		const raw = {
			id: "alias",
			headers: { "x-model": "one" },
			compat: { supportsTemperature: false },
			cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, tiers: [{ threshold: 100 }] },
		};
		const overrides = { alias: { reasoning: true, cost: { output: 6 }, samplingParams: { temperature: 0 } } };
		const config = {
			models: [raw],
			connection: { api: first.api },
			modelOverrides: overrides,
			headers: [],
			problems: [],
			revision: NO_CONFIG,
		} satisfies ProviderConfigView;
		assert.deepEqual(
			editedEntry(
				config,
				{ id: "alias", reasoning: false, cost: { input: 4, output: 5, cacheRead: 0, cacheWrite: 0 } },
				{ reasoning: false, input: "4", output: "5" },
			),
			{
				api: first.api,
				models: [{ ...raw, cost: { ...raw.cost, input: 4 } }],
				modelOverrides: { alias: { ...overrides.alias, reasoning: false, cost: { output: 5 } } },
			},
		);
	});
});
