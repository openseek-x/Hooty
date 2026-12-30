// Hooty：哪种语言里都看不到 Radius：中文说“Hooty 云”，别的说“Hooty Cloud”；换完字读得通；用户起的名字不动。

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Translation } from "@earendil-works/pi-roam/v1";
import { hootyEnglish } from "../hooty-abroad.ts";
import { languages } from "../languages.ts";
import { sources } from "../sources.ts";

const of = (locale: string) => languages.find((language) => language.locale === locale)!;
const messagesOf = (locale: string, namespace: string) =>
	of(locale).catalogs.find((catalog) => catalog.namespace === namespace)!.messages as Record<string, unknown>;

it("主页和导览使用 Hooty，保留用户名称和普通单词", () => {
	for (const { catalogs } of [...languages, hootyEnglish]) {
		const home = catalogs.find(({ namespace }) => namespace === "pi.home")!;
		const tour = catalogs.find(({ namespace }) => namespace === "pi.onboarding")!;
		assert.match(String(home.messages.openAnywhere), /Hooty/);
		assert.match(String(tour.messages.configureYourPi), /Hooty/);
		for (const [key, text] of said([home, tour])) assert.doesNotMatch(text, /\bPi\b/, key);
	}
	const welcome = messagesOf("zh-Hans", "pi.home").welcome as (name: string) => string;
	assert.equal(welcome("Pi"), "欢迎，Pi");
	assert.equal(
		hootyEnglish.catalogs.find(({ namespace }) => namespace === "pi.home")!.messages.pickProvider,
		undefined,
	);
});

it("远程访问被拒时提醒核对在线设备，限流时不承诺一分钟后重试", () => {
	const english = sources.find(({ catalog }) => catalog === "radius")!.messages.translations[0]!;
	const translated = languages.map(
		({ catalogs }) => catalogs.find(({ namespace }) => namespace === english.namespace)!,
	);
	for (const radius of [english, ...translated]) {
		assert.match(
			String(radius.messages.remoteNotEnabled),
			/在线|線上|online|オンライン|온라인|en línea|en ligne/i,
			radius.locale,
		);
		const limited = String(radius.messages.remoteRateLimited);
		assert.match(limited, /自动|自動|자동|automat|automát/i, radius.locale);
		assert.doesNotMatch(limited, /minute|minuto|[一1][分분]/i, radius.locale);
	}
});

it("页面不假定启动命令，用户配置使用 Hooty，保留传入的名称和路径", () => {
	for (const { catalogs } of [...languages, hootyEnglish]) {
		const chrome = catalogs.find(({ namespace }) => namespace === "pi.chrome")!;
		const origin = "Pi Roam ~/.config/pi/Radius";
		const off = chrome.messages.ownFolderOff as (origin: string) => string;
		assert.ok(off(origin).includes(origin));
		assert.match(String(chrome.messages.policyCheck), /config check/);
		assert.doesNotMatch(off(origin), /(?:hooty|pi-roam) paths/);
		const texts = said(catalogs)
			.map(([, text]) => text)
			.join("\n");
		assert.doesNotMatch(texts, /(?:hooty|pi-roam) (?:config check|paths|start|server)\b/);
		assert.match(texts, /~\/\.config\/hooty\/skills/);
		assert.doesNotMatch(texts, /~\/\.config\/pi\b/);
	}
});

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

/** 一份目录里每句话说出来的样子：带参数的传 `值` 进去，说不出来的（要数组、对象的）看写法。 */
function said(catalogs: readonly Translation[]): [key: string, text: string][] {
	return catalogs.flatMap(({ namespace, messages }) =>
		Object.entries(messages).map(([key, message]): [string, string] => {
			const name = `${namespace}.${key}`;
			if (typeof message === "string") return [name, message];
			try {
				return [name, String((message as (...args: unknown[]) => string)("值", "值", "值"))];
			} catch {
				return [name, String(message)];
			}
		}),
	);
}

for (const locale of ["de", "ja", "ko", "es", "fr"])
	describe(of(locale).name, () => {
		it("说的是 Hooty Cloud，没有一句话还写着 Radius", () => {
			const texts = said(of(locale).catalogs);
			assert.deepEqual(
				texts.filter(([, text]) => text.includes("Radius")).map(([key]) => key),
				[],
			);
			assert.doesNotMatch(JSON.stringify(of(locale).pluginTexts), /Radius/);
			assert.equal(messagesOf(locale, "pi.radius").connectionTitle, "Hooty Cloud");
			// 指路的地方换成了现在的位置，不是“全局 → Hooty Cloud 连接”。
			const open = messagesOf(locale, "pi.radius").openSettings as string;
			assert.match(open, /→ Hooty Cloud(?!-)/);
			assert.doesNotMatch(open, /Global|グローバル|전역/);
			for (const [key, text] of texts)
				if (key.startsWith("pi.onboarding.")) assert.doesNotMatch(text, /Pi Roam/, key);
			const label = messagesOf(locale, "pi.home").heroLabel as (line: string) => string;
			assert.equal(label("x"), locale === "ja" ? "Hooty：x" : locale === "fr" ? "Hooty\u00a0: x" : "Hooty: x");
		});
	});

it("德语的复合词用连字符连到底", () => {
	assert.equal(messagesOf("de", "pi.backup").radius, "Dein Hooty-Cloud-Konto");
	assert.equal(messagesOf("de", "pi.radius").signIn, "Bei Hooty Cloud anmelden");
});

it("用户自己起的名字不换", () => {
	for (const locale of ["de", "ja", "ko", "es", "fr"]) {
		const text = (messagesOf(locale, "pi.radius").removeNamed as (name: string) => string)("Radius");
		assert.match(text, /Radius/, locale);
		assert.match(text, /Hooty Cloud/, locale);
	}
});

describe("英文", () => {
	const messages = (namespace: string) =>
		hootyEnglish.catalogs.find((catalog) => catalog.namespace === namespace)!.messages as Record<string, unknown>;

	it("盖上去以后，没有一句话还写着 Radius", () => {
		const own = sources.map(({ messages }) => messages.translations[0]!);
		const shown = own.map((catalog) => ({
			...catalog,
			messages: {
				...catalog.messages,
				...hootyEnglish.catalogs.find(({ namespace }) => namespace === catalog.namespace)?.messages,
			},
		}));
		assert.deepEqual(
			said(shown)
				.filter(([, text]) => text.includes("Radius"))
				.map(([key]) => key),
			[],
		);
		assert.ok(hootyEnglish.catalogs.every((catalog) => catalog.override === true && catalog.locale === "en"));
	});

	it("只盖换过的句子", () => {
		assert.equal(messages("pi.radius").signIn, "Sign in to Hooty Cloud");
		assert.equal(messages("pi.radius").cancel, undefined);
		assert.equal((messages("pi.home").heroLabel as (line: string) => string)("x"), "Hooty: x");
		assert.equal(
			(messages("pi.auth").failedTo as (name: string) => string)("Radius"),
			"Signing in to Hooty Cloud failed.",
		);
	});

	it("插件的标题和介绍也没有 Radius", () => {
		const { plugins } = hootyEnglish.pluginTexts;
		for (const file of globSync("*/plugin.json", { cwd: fileURLToPath(new URL("../..", import.meta.url)) })) {
			const own = JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
			const { title, description } = { ...own, ...plugins[own.name] };
			assert.doesNotMatch(`${title} ${description}`, /Radius/, own.name);
		}
	});
});
