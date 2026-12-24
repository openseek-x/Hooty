// The page a browser lands on when it comes back to Pi from a sign-in page: Auth's callback and every other return a
// flow serves itself (an MCP server's loopback listener). It says Pi received the reply, not that it signed in: the
// flow's exchange of the code is still ahead and may fail. The provider's own words stay out.

import { oauthPageHtml } from "@earendil-works/pi-roam/v1/server";

/** What a return page says: the reply arrived, or the sign-in couldn't finish (a denial, a stray or broken return). */
export type ReturnOutcome = "received" | "failed";

/**
 * The return page for `outcome`, in pi-ai's OAuth page with Pi's logo.
 * Hooty：浏览器首选中文时（`languages`，它的 `Accept-Language`）说中文。
 */
export function returnPageHtml(outcome: ReturnOutcome, languages?: string | null): string {
	if (languages !== undefined && languages !== null && /^zh\b/i.test(languages)) {
		const words =
			outcome === "received"
				? { title: "正在登录", heading: "快好了", message: "可以关掉这个页面，回到 Hooty 完成登录。" }
				: { title: "正在登录", heading: "登录没有完成", message: "请回到 Hooty 再试一次。" };
		return oauthPageHtml(words).replace('<html lang="en">', '<html lang="zh-Hans">');
	}
	return outcome === "received"
		? oauthPageHtml({
				title: "Signing in",
				heading: "Almost done",
				message: "Hooty received the reply. You can close this tab and go back to Hooty to finish signing in.",
			})
		: oauthPageHtml({
				title: "Signing in",
				heading: "Signing in didn’t finish",
				message: "Hooty couldn’t finish signing in. Go back to Hooty and try again.",
			});
}
