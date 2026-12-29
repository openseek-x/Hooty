import type { RequestView } from "@earendil-works/pi-roam/v1";

// 只筛选已经读入的会话，加载下一页后沿用同一条件。
export function matching<T extends { readonly name: string }>(rows: readonly T[], query: string): readonly T[] {
	const needle = query.trim().toLowerCase();
	return needle === "" ? rows : rows.filter(({ name }) => name.toLowerCase().includes(needle));
}

/** 用手机本地日历判断是否今天，跨年时补上年份。 */
export function timeOptions(at: Date, today: Date): Intl.DateTimeFormatOptions {
	if (at.getFullYear() !== today.getFullYear()) return { year: "numeric", month: "numeric", day: "numeric" };
	if (at.getMonth() !== today.getMonth() || at.getDate() !== today.getDate())
		return { month: "numeric", day: "numeric" };
	return { hour: "2-digit", minute: "2-digit" };
}

/** 摘要可为空，未收到过回答的空会话不能标成“已回复”。 */
export function sessionDetail(status: string, summary: { readonly [field: string]: unknown } | null) {
	if (status === "working") return "mobileWorking";
	if (status === "failed") return "notifyFailed";
	if (summary?.run === "stopped") return "mobileStopped";
	return summary?.answeredAt ? "mobileDone" : "mobileNew";
}

/** 与主机收件箱一致，省掉由系统添加的根节点，保留项目和会话名称。 */
export function requestPlace(place: string): string {
	return place.replace(/^Root › /, "");
}

export function historyStatus(kind: NonNullable<RequestView["outcome"]>["kind"] | undefined) {
	switch (kind) {
		case undefined:
			return undefined;
		case "declined":
			return "mobileDeclined";
		case "resolved":
			return "mobileAnswered";
		case "expired":
			return "mobileExpired";
		case "closed":
			return "mobileClosed";
	}
}

/** 角标超过 99 时压缩成 99+，避免窄底栏里撑变形。 */
export function badgeText(count: number): string {
	return count > 99 ? "99+" : String(count);
}

/** 会话属于某个项目时在副标题前标出项目名，便于区分同名会话。 */
export function sessionSubtitle(project: string | undefined, status: string): string {
	return project ? `${project} · ${status}` : status;
}
