// 模型报错的常见原因，从原文里认出来，好用一句人话说清。认不出的照旧显示原文。
// 各家的写法不一样，只认状态码和常见说法；顺序有讲究：余额用完也常报 429，要排在“太频繁”前面。

/** 认得出的原因，对应 `messages.ts` 里的一句话。 */
export type FailureKind =
	| "failedKey"
	| "failedBalance"
	| "failedOften"
	| "failedLong"
	| "failedModel"
	| "failedRefused"
	| "failedBusy"
	| "failedNetwork";

const KINDS: readonly (readonly [FailureKind, RegExp])[] = [
	[
		"failedBalance",
		/\b402\b|insufficient[ _](?:quota|balance|funds|credits?)|exceeded your current quota|credit balance|payment required|billing|arrears|余额|欠费|额度(?:不足|已用)/i,
	],
	[
		"failedKey",
		/\b401\b|unauthori[sz]ed|authentication|(?:invalid|incorrect|missing|no|expired)[ _](?:x-)?api[ _-]?key|api key (?:is )?(?:invalid|expired|not valid)|token (?:is )?expired|密钥|令牌/i,
	],
	[
		"failedLong",
		/context[ _](?:length|window)|maximum context|prompt is too long|too many (?:input )?tokens|input is too long|超出.*(?:长度|上下文)/i,
	],
	["failedOften", /\b429\b|rate[ _-]?limit|too many requests|限流|频率|过于频繁/i],
	[
		"failedModel",
		/model[ _]not[ _]found|\bmodel\b.{0,80}\b(?:does not exist|not found|not supported)|no such model|模型不存在/i,
	],
	["failedRefused", /content[ _](?:filter|policy)|sensitive|refused to complete|data_inspection|敏感|安全审核/i],
	["failedBusy", /\b5(?:00|02|03|04|29)\b|overloaded|service unavailable|internal server error|bad gateway|繁忙/i],
	[
		"failedNetwork",
		/fetch failed|network|connection (?:error|refused|reset|closed|lost)|ECONN\w*|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|timed? ?out|socket|certificate/i,
	],
];

/** `detail` 说的是哪种原因；没有原文或认不出来是 `undefined`。 */
export function failureKind(detail: string | undefined): FailureKind | undefined {
	return detail === undefined ? undefined : KINDS.find(([, pattern]) => pattern.test(detail))?.[0];
}
