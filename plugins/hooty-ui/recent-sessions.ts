// 看的人能看到的所有会话，最近有动静的在前。通知靠它知道哪个做完了、哪个出错了。

import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { hooty } from "./plugin.ts";

export const RecentSessions = hooty.selection("recent-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
