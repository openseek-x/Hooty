// An explicit directory read, never a completion. A cursor changes only the query on the original address.
import { type Context, invalid, isChordError } from "@earendil-works/pi-roam/v1";
import { isHttpAddress } from "./check-config.ts";
import type { CompatibleApi, RequestAuth } from "./contract.ts";
import type { Candidate } from "./discovery.ts";
import { messages } from "./messages.ts";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 50;
const MAX_MODELS = 5000;
const TIMEOUT_MS = 15000;

function failure(reason: "discoveryFailed" | "discoveryFormat" | "discoveryLimit" | "discoverySlow" | "checkAddress") {
	return invalid("args", "providers: could not list endpoint models", { message: messages.message(reason) });
}

/** A gateway can echo the credential in its status text or body. Only its numeric code is safe to show. */
function httpFailure(status: number) {
	const message =
		status === 401
			? messages.message("discoveryUnauthorized")
			: status === 403
				? messages.message("discoveryDenied")
				: status === 429
					? messages.message("discoveryBusy")
					: messages.message("discoveryHttp", status);
	return invalid("args", `providers: list models returned HTTP ${status}`, { message });
}

type Fields = Record<string, unknown>;

function record(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(...values: unknown[]): number | undefined {
	return values.find(
		(value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
	);
}

function flag(value: unknown): boolean | undefined {
	if (typeof value === "boolean") return value;
	return record(value) && typeof value.supported === "boolean" ? value.supported : undefined;
}

function validText(value: unknown, secrets: readonly string[]): value is string {
	return (
		typeof value === "string" &&
		value.length <= 1024 &&
		value.trim() !== "" &&
		!/\p{Cc}/u.test(value) &&
		!secrets.some((secret) => value === secret || (secret.length >= 6 && value.includes(secret)))
	);
}

/** Keep unrecognised deployment IDs. Exclude known non-chat families and explicitly incompatible modalities. */
const OTHER =
	/(?:^|\/)(?:text-embedding-|text-moderation-|omni-moderation-|whisper-|tts-|dall-e-|gpt-image-|imagen-|veo-|gemini-embedding-|embedding-|rerank-)|^gemini-.*-(?:tts|image)(?:-|$)|^gpt-.*-(?:transcribe|tts|realtime)(?:-|$)/i;

function candidate(row: unknown, google: boolean, secrets: readonly string[]): Candidate | undefined {
	if (!record(row)) throw failure("discoveryFormat");
	const raw = google ? row.name : row.id;
	if (!validText(raw, secrets)) throw failure("discoveryFormat");
	const id = google ? raw.replace(/^models\//, "") : raw;
	if (!id.trim() || id.trim() !== id || !validText(id, secrets)) throw failure("discoveryFormat");
	const methods = row.supportedGenerationMethods;
	if (google && Array.isArray(methods) && !methods.includes("generateContent")) return undefined;
	const architecture = record(row.architecture) ? row.architecture : {};
	const output = architecture.output_modalities ?? row.output_modalities;
	if (OTHER.test(id) || (Array.isArray(output) && !output.includes("text"))) return undefined;
	const provider = record(row.top_provider) ? row.top_provider : {};
	const capabilities = record(row.capabilities) ? row.capabilities : {};
	const input = architecture.input_modalities ?? row.input_modalities;
	const params = row.supported_parameters;
	const name = google ? row.displayName : (row.display_name ?? row.name);
	const contextWindow = positive(
		row.inputTokenLimit,
		row.max_input_tokens,
		provider.context_length,
		row.context_length,
		row.context_window,
		row.max_model_len,
		row.contextWindow,
	);
	const maxTokens = positive(
		row.outputTokenLimit,
		row.max_output_tokens,
		row.max_tokens,
		provider.max_completion_tokens,
		row.max_completion_tokens,
		row.maxTokens,
	);
	const reasoning =
		flag(row.thinking) ??
		flag(capabilities.thinking) ??
		flag(row.reasoning) ??
		flag(row.supports_reasoning) ??
		(Array.isArray(params) && (params.includes("reasoning") || params.includes("reasoning_effort"))
			? true
			: undefined);
	const images =
		flag(capabilities.image_input) ??
		flag(row.supports_vision) ??
		(Array.isArray(input) ? input.includes("image") : undefined);
	return {
		id,
		...(validText(name, secrets) && name !== id ? { name } : {}),
		...(contextWindow === undefined ? {} : { contextWindow }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(reasoning === undefined ? {} : { reasoning }),
		...(images === undefined ? {} : { images }),
	};
}

/** The total budget includes pagination and decompressed bytes. Never include the URL, response or key in an error. */
export async function discoverModels(
	api: CompatibleApi,
	baseUrl: string,
	auth: RequestAuth["auth"],
	ctx: Context,
): Promise<Candidate[]> {
	if (!isHttpAddress(baseUrl)) throw failure("checkAddress");
	const url = new URL(baseUrl);
	if (url.username || url.password || url.hash) throw failure("checkAddress");
	if (api === "mistral-conversations") throw failure("discoveryFailed");
	const google = api === "google-generative-ai";
	const anthropic = api === "anthropic-messages";
	const path = url.pathname.replace(/\/+$/, "");
	url.pathname = path + (anthropic && !path.endsWith("/v1") ? "/v1/models" : "/models");
	const cursor = google ? "pageToken" : anthropic ? "after_id" : "after";
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const signal = ctx.abortSignal ? AbortSignal.any([timeout, ctx.abortSignal]) : timeout;
	const found = new Map<string, Candidate>();
	const seen = new Set<string>();
	let left = MAX_BYTES;
	try {
		const headers = new Headers({ accept: "application/json" });
		if (anthropic) headers.set("anthropic-version", "2023-06-01");
		if (auth.apiKey) {
			if (google) headers.set("x-goog-api-key", auth.apiKey);
			else if (anthropic) headers.set("x-api-key", auth.apiKey);
			else headers.set("authorization", `Bearer ${auth.apiKey}`);
		}
		const configured = Object.entries(auth.headers ?? {});
		for (const [name, value] of configured) {
			if (value === null) headers.delete(name);
			else headers.set(name, value);
		}
		// Some gateways serve Anthropic messages but authenticate their model directory with Bearer.
		// An explicit header (even one set to null) takes precedence over protocol defaults.
		const negotiate =
			anthropic &&
			!/(^|\.)anthropic\.com\.?$/.test(url.hostname) &&
			!configured.some(([name]) => /^(authorization|x-api-key)$/i.test(name));
		const read = () => fetch(url, { headers, signal, redirect: "manual" });
		const secrets = [auth.apiKey, ...Object.values(auth.headers ?? {})].filter((value): value is string => !!value);
		for (let page = 0; page < MAX_PAGES; page++) {
			let response = await read();
			if (page === 0 && response.status === 401 && negotiate && auth.apiKey) {
				await response.body?.cancel();
				headers.delete("x-api-key");
				headers.set("authorization", `Bearer ${auth.apiKey}`);
				response = await read();
			}
			if (!response.ok) {
				await response.body?.cancel();
				throw httpFailure(response.status);
			}
			if (!response.body) throw failure("discoveryFormat");
			const decoder = new TextDecoder();
			let text = "";
			for await (const chunk of response.body) {
				left -= chunk.length;
				if (left < 0) throw failure("discoveryLimit");
				text += decoder.decode(chunk, { stream: true });
			}
			const body: unknown = JSON.parse(text + decoder.decode());
			if (!record(body)) throw failure("discoveryFormat");
			const rows = google ? body.models : body.data;
			if (!Array.isArray(rows)) throw failure("discoveryFormat");
			for (const row of rows) {
				const model = candidate(row, google, secrets);
				if (model && !found.has(model.id)) found.set(model.id, model);
				if (found.size > MAX_MODELS) throw failure("discoveryLimit");
			}
			const next = google ? body.nextPageToken : body.has_more === true ? body.last_id : undefined;
			if (google ? !next : body.has_more !== true) return [...found.values()];
			if (typeof next !== "string" || !next || seen.has(next)) throw failure("discoveryFormat");
			seen.add(next);
			url.searchParams.set(cursor, next);
		}
		throw failure("discoveryLimit");
	} catch (error) {
		ctx.abortSignal?.throwIfAborted();
		if (isChordError(error)) throw error;
		if (timeout.aborted) throw failure("discoverySlow");
		if (error instanceof SyntaxError) throw failure("discoveryFormat");
		// Fetch and header errors can contain request data.
		throw failure("discoveryFailed");
	}
}
