// Hooty：中文里看不到 Radius，说的都是“Hooty 云”；换完字读得通；别的语言不动。

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { languages } from "../languages.ts";

const of = (locale: string) => languages.find((language) => language.locale === locale)!;
const messagesOf = (locale: string, namespace: string) =>
	of(locale).catalogs.find((catalog) => catalog.namespace === namespace)!.messages as Record<string, unknown>;

for (const [locale, cloud] of [
	["zh-Hans", "Hooty 云"],
	["zh-Hant", "Hooty 雲"],
] as const)
	describe(of(locale).name, () => {
		it("没有一句话还写着 Radius", () => {
			const left = of(locale).catalogs.flatMap(({ namespace, messages }) =>
				Object.entries(messages)
					// 带参数的句子看写法：不管传什么进来，它自己都不写 Radius。
					.filter(([, message]) => String(message).replace('"Radius" ? cloud', "").includes("Radius"))
					.map(([key]) => `${namespace}.${key}`),
			);
			assert.deepEqual(left, []);
			assert.doesNotMatch(JSON.stringify(of(locale).pluginTexts), /Radius/);
		});

		it("名字后面跟汉字时不留空格，登录的句子也换了名字", () => {
			const texts = of(locale).catalogs.flatMap(({ messages }) =>
				Object.values(messages).filter((message) => typeof message === "string"),
			);
			assert.ok(texts.some((text) => text.includes(cloud)));
			for (const text of texts) assert.doesNotMatch(text, new RegExp(`${cloud} \\p{Script=Han}`, "u"));
			const failedTo = messagesOf(locale, "pi.auth").failedTo as (provider: string) => string;
			assert.match(failedTo("Radius"), new RegExp(cloud));
			assert.match(failedTo("OpenRouter"), /OpenRouter/);
			const managed = messagesOf(locale, "pi.things.page").managedRosterGroup as (provider: string) => string;
			assert.match(managed(cloud), /团队|團隊/);
		});
	});

it("英文和其他语言照旧", () => {
	assert.match(JSON.stringify(of("ja").catalogs), /Radius/);
	assert.doesNotMatch(JSON.stringify(of("ja").catalogs), /Hooty/);
});
