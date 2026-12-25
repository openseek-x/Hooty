// 定时任务的频率规则：解析标准 5 段 cron 表达式，按指定时区算下一次触发时间。
// 纯函数，服务端、网页和测试共用。支持 *、列表、区间、步长、月份和星期的英文名，以及 @daily 等简写。
// 日期和星期都写了时，满足任一个就算；只写一个时，必须满足它（Vixie cron 的规则）。

export type CronSpec = {
	readonly minutes: readonly number[];
	readonly hours: readonly number[];
	readonly days: readonly number[];
	readonly months: readonly number[];
	readonly weekdays: readonly number[];
	readonly domStar: boolean;
	readonly dowStar: boolean;
};

export type CronError = "empty" | "fields" | "syntax" | "macro";

export type CronResult =
	| { readonly ok: true; readonly spec: CronSpec }
	| { readonly ok: false; readonly error: CronError };

const MACROS: Readonly<Record<string, string>> = {
	"@yearly": "0 0 1 1 *",
	"@annually": "0 0 1 1 *",
	"@monthly": "0 0 1 * *",
	"@weekly": "0 0 * * 0",
	"@daily": "0 0 * * *",
	"@midnight": "0 0 * * *",
	"@hourly": "0 * * * *",
};

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;
const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;

/** 解析 cron 表达式；失败时给出错误类别。 */
export function parseCron(expr: string): CronResult {
	const trimmed = expr.trim();
	if (trimmed === "") return { ok: false, error: "empty" };
	let text = trimmed;
	if (trimmed.startsWith("@")) {
		const macro = MACROS[trimmed.toLowerCase()];
		if (macro === undefined) return { ok: false, error: "macro" };
		text = macro;
	}
	const fields = text.split(/\s+/);
	if (fields.length !== 5) return { ok: false, error: "fields" };
	const [minuteRaw, hourRaw, dayRaw, monthRaw, weekdayRaw] = fields as [string, string, string, string, string];
	const minutes = parseField(minuteRaw, 0, 59);
	const hours = parseField(hourRaw, 0, 23);
	const days = parseField(dayRaw, 1, 31);
	const months = parseField(monthRaw, 1, 12, MONTH_NAMES, 1);
	const weekdaysRaw = parseField(weekdayRaw, 0, 7, DAY_NAMES, 0);
	if (minutes === null || hours === null || days === null || months === null || weekdaysRaw === null)
		return { ok: false, error: "syntax" };
	// 星期 7 也是星期日。
	const weekdays = [...new Set(weekdaysRaw.map((day) => (day === 7 ? 0 : day)))].sort((a, b) => a - b);
	return {
		ok: true,
		spec: { minutes, hours, days, months, weekdays, domStar: dayRaw === "*", dowStar: weekdayRaw === "*" },
	};
}

/** 一个字段里的一个值：数字，或月份/星期的英文名。 */
function fieldValue(
	text: string,
	min: number,
	max: number,
	names: readonly string[] | undefined,
	nameBase: number,
): number | undefined {
	if (names !== undefined) {
		const index = names.indexOf(text.toUpperCase() as (typeof names)[number]);
		if (index >= 0) return index + nameBase;
	}
	if (!/^\d+$/.test(text)) return undefined;
	const value = Number(text);
	return value >= min && value <= max ? value : undefined;
}

/** 解析一个字段（逗号分隔的若干项，每项可以是 *、a、a-b、带 /步长）；写法不对时返回 null。 */
function parseField(
	raw: string,
	min: number,
	max: number,
	names?: readonly string[],
	nameBase = 0,
): number[] | null {
	const values = new Set<number>();
	for (const part of raw.split(",")) {
		if (part === "") return null;
		const pieces = part.split("/");
		if (pieces.length > 2) return null;
		const base = pieces[0]!;
		const stepText = pieces[1];
		let step = 1;
		if (stepText !== undefined) {
			if (!/^\d+$/.test(stepText)) return null;
			step = Number(stepText);
			if (step < 1) return null;
		}
		let from: number;
		let to: number;
		if (base === "*") {
			from = min;
			to = max;
		} else if (base.includes("-")) {
			const range = base.split("-");
			if (range.length !== 2) return null;
			const start = fieldValue(range[0]!, min, max, names, nameBase);
			const end = fieldValue(range[1]!, min, max, names, nameBase);
			if (start === undefined || end === undefined || start > end) return null;
			from = start;
			to = end;
		} else {
			const single = fieldValue(base, min, max, names, nameBase);
			if (single === undefined) return null;
			from = single;
			// a/n：从 a 开始每隔 n 一个，直到字段上限。
			to = stepText === undefined ? single : max;
		}
		for (let value = from; value <= to; value += step) values.add(value);
	}
	return [...values].sort((a, b) => a - b);
}

/** 时区名字是否认识。 */
export function timezoneOk(timezone: string): boolean {
	return timezone !== "" && timezone.length <= 100 && formatterOf(timezone) !== undefined;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timezone: string): Intl.DateTimeFormat | undefined {
	const known = formatters.get(timezone);
	if (known !== undefined) return known;
	try {
		const made = new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
		formatters.set(timezone, made);
		return made;
	} catch {
		return undefined;
	}
}

type Local = {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
};

function localParts(ms: number, timezone: string): Local | undefined {
	const format = formatterOf(timezone);
	if (format === undefined) return undefined;
	const parts = format.formatToParts(ms);
	const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? NaN);
	const year = get("year");
	const month = get("month");
	const day = get("day");
	const hour = get("hour");
	const minute = get("minute");
	const second = get("second");
	if (![year, month, day, hour, minute, second].every(Number.isFinite)) return undefined;
	return { year, month, day, hour, minute, second };
}

/** 本地墙上时间（按 UTC 编码的毫秒数），只用来比较先后。 */
function wallOf(local: Local): number {
	return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
}

/** 时刻 `ms` 在 `timezone` 的 UTC 偏移（毫秒，东边为正）。 */
function offsetAt(ms: number, timezone: string): number {
	const local = localParts(ms, timezone)!;
	return wallOf(local) - Math.floor(ms / 1000) * 1000;
}

/**
 * 本地墙上时间（年月日时分）在 `timezone` 对应的时刻：
 * - 正常时间：唯一对应的时刻；
 * - 夏令时重复的一小时：取较早的那次；
 * - 夏令时跳过的一小时：往后顺延（如 02:30 → 03:30）。
 */
function instantOf(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	timezone: string,
): number {
	const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
	// 前后一天各取一次偏移，足以覆盖跨夏令时切换时的两个候选偏移。
	const offsets = new Set([
		offsetAt(wanted - 86_400_000, timezone),
		offsetAt(wanted, timezone),
		offsetAt(wanted + 86_400_000, timezone),
	]);
	const exact: number[] = [];
	const shifted: number[] = [];
	for (const offset of offsets) {
		const candidate = wanted - offset;
		const wall = wallOf(localParts(candidate, timezone)!);
		if (wall === wanted) exact.push(candidate);
		else if (wall > wanted) shifted.push(candidate);
	}
	if (exact.length > 0) return Math.min(...exact);
	if (shifted.length > 0) return Math.min(...shifted);
	// 少见的时区规则：从请求的墙上时间起逐步往后找第一个有效时刻。
	const base = wanted - offsetAt(wanted, timezone);
	for (let step = 0; step <= 4 * 60; step += 15) {
		const candidate = base + step * 60_000;
		if (wallOf(localParts(candidate, timezone)!) >= wanted) return candidate;
	}
	return base;
}

/** 时刻在时区里的本地日期时间，如 `2026-12-25 09:00`。 */
export function localTimeLabel(ms: number, timezone: string): string {
	const local = localParts(ms, timezone);
	if (local === undefined) return "";
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${local.year}-${pad(local.month)}-${pad(local.day)} ${pad(local.hour)}:${pad(local.minute)}`;
}

/** 搜索范围：足够覆盖闰年 2 月 29 日跨过一个非闰世纪的 8 年间隔。 */
const MAX_SEARCH_DAYS = 366 * 8 + 2;

/**
 * 规则 `expr` 在时区 `timezone` 里严格晚于 `after` 的下一次触发时刻（毫秒）；规则或时区不对、或 8 年内没有时返回 null。
 */
export function nextOccurrence(expr: string, after: number, timezone: string): number | null {
	const parsed = parseCron(expr);
	if (!parsed.ok) return null;
	const start = localParts(after, timezone);
	if (start === undefined) return null;
	const { spec } = parsed;
	// 用 UTC 日期做本地日历的逐日步进，只借它算年月日和星期。
	let dayMs = Date.UTC(start.year, start.month - 1, start.day);
	for (let i = 0; i < MAX_SEARCH_DAYS; i++, dayMs += 86_400_000) {
		const date = new Date(dayMs);
		const year = date.getUTCFullYear();
		const month = date.getUTCMonth() + 1;
		const day = date.getUTCDate();
		if (!spec.months.includes(month)) continue;
		const weekday = date.getUTCDay();
		const domMatch = spec.days.includes(day);
		const dowMatch = spec.weekdays.includes(weekday);
		const matches =
			spec.domStar && spec.dowStar
				? true
				: spec.domStar
					? dowMatch
					: spec.dowStar
						? domMatch
						: domMatch || dowMatch;
		if (!matches) continue;
		let best: number | undefined;
		for (const hour of spec.hours) {
			for (const minute of spec.minutes) {
				const candidate = instantOf(year, month, day, hour, minute, timezone);
				if (candidate > after && (best === undefined || candidate < best)) best = candidate;
			}
		}
		if (best !== undefined) return best;
	}
	return null;
}
