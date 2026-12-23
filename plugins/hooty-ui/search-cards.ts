// 联网搜索和读网页在对话步骤里怎么写：“搜索了 蓝鲸 新闻”“读了 news.example.com”。工具在 Hooty 云上，这里只管显示。

import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { type CardCall, type Label, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";

export function searchCards(self: FacetSelf): void {
	toolCard(self, "mcp__hooty__web_search", {
		describe: (call) => searched(call, "searched"),
		running: (call) => searched(call, "searching"),
	});
	toolCard(self, "mcp__hooty__web_fetch", {
		describe: (call) => read(call, "readPage"),
		running: (call) => read(call, "readingPage"),
	});
}

function searched(call: CardCall, words: "searched" | "searching"): Label {
	const query = argument(call, "query") ?? "";
	return { kind: "search", verb: messages.message(words, query), object: query };
}

function read(call: CardCall, words: "readPage" | "readingPage"): Label {
	const url = argument(call, "url") ?? "";
	// 只写网站名，整个网址太长；点开这一步能看到全的。
	const site = URL.parse(url)?.host || url;
	return { kind: "read", verb: messages.message(words, site), object: site };
}

/** 参数是 AI 写的，可能缺，也可能不是文字。 */
function argument(call: CardCall, name: string): string | undefined {
	const value = call.args.kind === "object" ? call.args.value[name] : undefined;
	return typeof value === "string" ? value.trim() : undefined;
}
