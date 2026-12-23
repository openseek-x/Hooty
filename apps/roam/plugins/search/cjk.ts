// 中文和日文的词之间没有空格，SQLite 自带的分词会把一整句当成一个词，搜其中几个字就搜不到。
// 存进索引和查询时，在这些字的两边加一个看不见的零宽空格，让每个字各算一个词；连着的几个字仍按原来的顺序匹配。
// 从索引里读出来给人和 AI 看的摘录要用 `joined` 去掉它。

/** 零宽空格：SQLite 的分词把它当分隔，屏幕上不占地方。 */
const GAP = "\u200b";

const BETWEEN =
	/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu;

/** 有没有中文或日文。 */
export function hasCjk(text: string): boolean {
	return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
}

/** 建索引和查询用的写法：每个中文、日文字各自成词。 */
export function spaced(text: string): string {
	return text.replace(BETWEEN, GAP);
}

/** 给人看的写法。 */
export function joined(text: string): string {
	return text.replaceAll(GAP, "");
}
