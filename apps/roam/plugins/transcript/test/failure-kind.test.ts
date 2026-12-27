// Provider failure metadata is authoritative. Free text remains visible verbatim.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type FailureKind, failureKind } from "../failure-kind.ts";

it("uses the provider response and prefers its error code to an ambiguous HTTP status", () => {
	const cases: readonly (readonly [string, FailureKind])[] = [
		['401 {"error":{"message":"Failed","type":"authentication_error"}}', "failedKey"],
		['402 {"error":{"message":"Insufficient Balance"}}', "failedBalance"],
		['429: {"error":{"code":"insufficient_quota"}}', "failedBalance"],
		['{"status":429,"error":{"message":"401 tokens requested"}}', "failedOften"],
		['{"statusCode":500,"message":"billing service unavailable"}', "failedBusy"],
		['{"error":{"code":"context_length_exceeded"}}', "failedLong"],
		['{"code":"model_not_found"}', "failedModel"],
		['{"error":{"type":"content_policy_violation"}}', "failedRefused"],
		['{"code":"ECONNREFUSED"}', "failedNetwork"],
	];
	for (const [detail, kind] of cases) assert.equal(failureKind(detail), kind, detail);
});

it("uses the final diagnostic or stop reason, never a recovered transport failure", () => {
	const type = "pi_messages_response_failure";
	assert.equal(
		failureKind("billing", {
			diagnostics: [{ type, timestamp: 1, details: { status: 429, error: { code: "insufficient_quota" } } }],
		}),
		"failedBalance",
	);
	assert.equal(
		failureKind(undefined, {
			diagnostics: [
				{ type: "bedrock_response_failure", timestamp: 2, details: { errorCode: "ThrottlingException" } },
			],
		}),
		"failedOften",
	);
	assert.equal(failureKind('{"status":401}', { rawStopReason: "incomplete.content_filter" }), "failedRefused");
	assert.equal(failureKind(undefined, { rawStopReason: "network_error" }), "failedNetwork");
	assert.equal(
		failureKind("unknown", {
			diagnostics: [
				{ type: "provider_transport_failure", timestamp: 3, error: { message: "failed", code: "ECONNRESET" } },
			],
		}),
		undefined,
	);
});

it("leaves prose, unrelated numbers and malformed payloads alone", () => {
	for (const detail of [
		undefined,
		"",
		"401 tokens requested",
		"HTTP 500: billing service unavailable",
		"429 You exceeded your current quota",
		"429 余额不足或无可用资源包,请充值。",
		"No API key for provider deepseek",
		"prompt is too long",
		"网络正常，余额已更新",
		"Provider finish_reason: content_filter",
		"Connection error.: fetch failed",
		'log: {"status":401}',
		'429: {"error":',
		'{"error":{"message":"billing","code":{}}}',
		'{"status":"401 tokens"}',
	])
		assert.equal(failureKind(detail), undefined, detail);
});
