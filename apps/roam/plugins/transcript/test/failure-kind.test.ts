// 各家模型服务真实报错的写法：认得出的归到一句人话，认不出的留着原文。
import assert from "node:assert/strict";
import { it } from "node:test";
import { type FailureKind, failureKind } from "../failure-kind.ts";

const CASES: readonly (readonly [string, FailureKind | undefined])[] = [
	["401 Incorrect API key provided: sk-xxx. You can find your API key at …", "failedKey"],
	['401 {"error":{"message":"Authentication Fails (no such user)","type":"authentication_error"}}', "failedKey"],
	["No API key for provider deepseek", "failedKey"],
	['402 {"error":{"message":"Insufficient Balance"}}', "failedBalance"],
	["429 You exceeded your current quota, please check your plan and billing details.", "failedBalance"],
	["429 余额不足或无可用资源包,请充值。", "failedBalance"],
	["429 Rate limit reached for requests", "failedOften"],
	["您的账户已达到速率限制，请您控制请求频率", "failedOften"],
	["400 This model's maximum context length is 65536 tokens.", "failedLong"],
	["prompt is too long: 210000 tokens > 200000 maximum", "failedLong"],
	["404 The model `gpt-x` does not exist or you do not have access to it.", "failedModel"],
	["Provider finish_reason: content_filter", "failedRefused"],
	["529 Overloaded", "failedBusy"],
	["503 Service Unavailable", "failedBusy"],
	["Connection error.: fetch failed", "failedNetwork"],
	["connect ECONNREFUSED 127.0.0.1:7890", "failedNetwork"],
	["Provider finish_reason: network_error", "failedNetwork"],
	["Something nobody has seen before", undefined],
	["", undefined],
];

it("recognizes the common failures and leaves the rest alone", () => {
	for (const [detail, kind] of CASES) assert.equal(failureKind(detail), kind, detail);
	assert.equal(failureKind(undefined), undefined);
});
