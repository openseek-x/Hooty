// 定时任务的简单频率：常用的“每小时 / 每天 / 工作日 / 每周 / 每月”和标准 5 段 cron 互相转换。
// 页面用它给不想写 cron 的人选频率；手写的、认不出来的 cron 原样留成“自定义”。
// 纯函数，网页和测试共用；cron 本身的解析与算下一次时间在 `schedule-cron.ts`。

import { parseCron } from "./schedule-cron.ts";

/** 简单频率；`custom` 带着原来的 cron 文本。 */
export type Frequency =
	| { readonly kind: "hourly"; readonly minute: number }
	| { readonly kind: "daily"; readonly hour: number; readonly minute: number }
	| { readonly kind: "weekdays"; readonly hour: number; readonly minute: number }
	| { readonly kind: "weekly"; readonly weekday: number; readonly hour: number; readonly minute: number }
	| { readonly kind: "monthly"; readonly day: number; readonly hour: number; readonly minute: number }
	| { readonly kind: "custom"; readonly cron: string };

/** 频率选择里能选的几种。 */
export const FREQUENCY_KINDS = ["hourly", "daily", "weekdays", "weekly", "monthly", "custom"] as const;

/** 一天 24 小时、一小时 60 分钟、一月 31 天；星期按周一在前、周日在后的顺序给页面选。 */
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const MINUTES = Array.from({ length: 60 }, (_, minute) => minute);
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, index) => index + 1);

/** 钟点写成两位数，如 `09:05`。 */
export function clockText(hour: number, minute: number): string {
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 频率转成 cron 表达式。 */
export function cronOf(frequency: Frequency): string {
	switch (frequency.kind) {
		case "hourly":
			return `${frequency.minute} * * * *`;
		case "daily":
			return `${frequency.minute} ${frequency.hour} * * *`;
		case "weekdays":
			return `${frequency.minute} ${frequency.hour} * * 1-5`;
		case "weekly":
			return `${frequency.minute} ${frequency.hour} * * ${frequency.weekday}`;
		case "monthly":
			return `${frequency.minute} ${frequency.hour} ${frequency.day} * *`;
		case "custom":
			return frequency.cron;
	}
}

/** 从 cron 表达式认出简单频率；认不出来（写法不对、或不是这几种）就返回自定义。 */
export function frequencyOf(cron: string): Frequency {
	const parsed = parseCron(cron);
	if (!parsed.ok) return { kind: "custom", cron };
	const { minutes, hours, days, months, weekdays } = parsed.spec;
	// 这几种都要求月份不限、分钟只有一个值。
	if (months.length !== 12 || minutes.length !== 1) return { kind: "custom", cron };
	const minute = minutes[0] as number;
	const allDays = days.length === 31;
	const allWeekdays = weekdays.length === 7;
	// 每小时：时、日、周都不限。
	if (hours.length === 24 && allDays && allWeekdays) return { kind: "hourly", minute };
	if (hours.length !== 1) return { kind: "custom", cron };
	const hour = hours[0] as number;
	if (allDays) {
		if (allWeekdays) return { kind: "daily", hour, minute };
		if (weekdays.length === 5 && weekdays.every((day, index) => day === index + 1))
			return { kind: "weekdays", hour, minute };
		if (weekdays.length === 1) return { kind: "weekly", weekday: weekdays[0] as number, hour, minute };
		return { kind: "custom", cron };
	}
	if (days.length === 1 && allWeekdays) return { kind: "monthly", day: days[0] as number, hour, minute };
	return { kind: "custom", cron };
}

/** 换一种频率：尽量保留已经选好的时间，从“每小时”或“自定义”换过来时用 9:00。 */
export function withKind(frequency: Frequency, kind: Frequency["kind"]): Frequency {
	const hour = frequency.kind === "hourly" || frequency.kind === "custom" ? 9 : frequency.hour;
	const minute = frequency.kind === "custom" ? 0 : frequency.minute;
	switch (kind) {
		case "hourly":
			return { kind: "hourly", minute };
		case "daily":
			return { kind: "daily", hour, minute };
		case "weekdays":
			return { kind: "weekdays", hour, minute };
		case "weekly":
			return { kind: "weekly", weekday: frequency.kind === "weekly" ? frequency.weekday : 1, hour, minute };
		case "monthly":
			return { kind: "monthly", day: frequency.kind === "monthly" ? frequency.day : 1, hour, minute };
		case "custom":
			return { kind: "custom", cron: cronOf(frequency) };
	}
}
