// 派工与群回复沿用普通会话的推理档位。关闭时交给模型提供方处理，不指定档位。
import { createLanguage } from "@earendil-works/pi-roam/v1";
import type { Agent } from "@earendil-works/pi-roam/v1/worker";
import { messages } from "./messages.ts";

export function botModelOptions({ thinkingLevel }: Agent, signal: AbortSignal) {
	return { signal, maxTokens: 4096, ...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }) };
}

// 工作进程没有页面语言，按真人发言选取状态文案。
export function botMessages(question: string) {
	const locale = /[開場選驟計劃準備單點擇]/u.test(question)
		? "zh-Hant"
		: /\p{Script=Han}/u.test(question)
			? "zh-Hans"
			: "en";
	return messages.in(
		createLanguage(locale, { catalogs: new Map(), own: new Map(), locales: [] }, (report) => {
			throw new Error(`hooty: ${report.kind}`);
		}),
	);
}
