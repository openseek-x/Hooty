// 看的人能看到的所有会话，最近有动静的在前。通知靠它知道哪个做完了、哪个出错了。

import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { hooty } from "./plugin.ts";

export const RecentSessions = hooty.selection("recent-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

// 成果可能直接属于项目，也可能属于里面的会话。沿用主机按读者授权过滤、分页后的列表。
export const MobileResults = hooty.selection("mobile-results", {
	kinds: [DocumentKind, BoardKind, WidgetKind],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
