/** The number fields of "+ Add model": the limits, then the prices per million tokens. */
export type NumberField = "contextWindow" | "maxTokens" | "input" | "output" | "cacheRead" | "cacheWrite";

/** No number typed. Never changed. */
export const NO_NUMBERS: Readonly<Record<NumberField, string>> = {
	contextWindow: "",
	maxTokens: "",
	input: "",
	output: "",
	cacheRead: "",
	cacheWrite: "",
};

/**
 * `numbers` as numbers (an empty field: none); `undefined` while one isn't a number, or a limit isn't a positive whole
 * one, or a price is negative.
 */
export function parsedNumbers(
	numbers: Readonly<Record<NumberField, string>>,
): Partial<Record<NumberField, number>> | undefined {
	const found: Partial<Record<NumberField, number>> = {};
	for (const [field, text] of Object.entries(numbers) as [NumberField, string][]) {
		if (text.trim() === "") continue;
		const value = Number(text);
		const limit = field === "contextWindow" || field === "maxTokens";
		if (!Number.isFinite(value) || value < 0 || (limit && (value === 0 || !Number.isSafeInteger(value))))
			return undefined;
		found[field] = value;
	}
	return found;
}
