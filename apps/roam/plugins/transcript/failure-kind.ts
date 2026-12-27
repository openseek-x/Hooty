// Only provider codes, stop reasons and structured response status identify a model failure.
import type { AssistantMessage } from "@earendil-works/pi-roam/v1/web";

/** Titles in messages.ts. An unknown failure keeps its original detail visible. */
export type FailureKind =
	| "failedKey"
	| "failedBalance"
	| "failedOften"
	| "failedLong"
	| "failedModel"
	| "failedRefused"
	| "failedBusy"
	| "failedNetwork";

const CODES = new Map<string, FailureKind>([
	["invalid_api_key", "failedKey"],
	["authentication_error", "failedKey"],
	["insufficient_quota", "failedBalance"],
	["insufficient_balance", "failedBalance"],
	["rate_limit_exceeded", "failedOften"],
	["rate_limit_error", "failedOften"],
	["ThrottlingException", "failedOften"],
	["context_length_exceeded", "failedLong"],
	["model_not_found", "failedModel"],
	["content_filter", "failedRefused"],
	["incomplete.content_filter", "failedRefused"],
	["content_policy_violation", "failedRefused"],
	["overloaded_error", "failedBusy"],
	["ServiceUnavailableException", "failedBusy"],
	["network_error", "failedNetwork"],
	["ECONNRESET", "failedNetwork"],
	["ECONNREFUSED", "failedNetwork"],
	["ETIMEDOUT", "failedNetwork"],
]);

const STATUS = new Map<number, FailureKind>([
	[401, "failedKey"],
	[402, "failedBalance"],
	[429, "failedOften"],
	[500, "failedBusy"],
	[502, "failedBusy"],
	[503, "failedBusy"],
	[504, "failedBusy"],
	[529, "failedBusy"],
]);

function code(value: unknown): FailureKind | undefined {
	return typeof value === "string" ? CODES.get(value) : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A specific provider code (e.g. insufficient_quota) takes precedence over a shared HTTP status (429). */
function response(body: Record<string, unknown>, status?: number): FailureKind | undefined {
	const error = record(body.error) ? body.error : body;
	const http = body.status ?? body.statusCode ?? status;
	return (
		code(error.code) ??
		code(error.type) ??
		code(body.errorCode) ??
		(typeof http === "number" ? STATUS.get(http) : undefined)
	);
}

/** Some providers preserve a JSON body in errorMessage, optionally framed by the SDK as "status: JSON" or "status JSON". */
function fromBody(detail: string): FailureKind | undefined {
	const start = detail.indexOf("{");
	if (start < 0) return undefined;
	const frame = detail.slice(0, start).trim();
	const status = Number.parseInt(frame, 10);
	if (frame && frame !== String(status) && frame !== `${status}:`) return undefined;
	let body: unknown;
	try {
		body = JSON.parse(detail.slice(start));
	} catch (error) {
		// A truncated body is still useful to the reader, but cannot identify the failure.
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
	return record(body) ? response(body, status) : undefined;
}

/** Ignore transport diagnostics from earlier, recovered attempts (e.g. a WebSocket fallback to SSE). */
export function failureKind(
	detail: string | undefined,
	message?: Pick<AssistantMessage, "rawStopReason" | "diagnostics">,
): FailureKind | undefined {
	const reason = code(message?.rawStopReason);
	if (reason) return reason;
	const failure = message?.diagnostics?.findLast(
		({ type }) => type === "pi_messages_response_failure" || type === "bedrock_response_failure",
	);
	return (
		code(failure?.error?.code) ??
		(failure?.details && response(failure.details)) ??
		(detail ? fromBody(detail) : undefined)
	);
}
