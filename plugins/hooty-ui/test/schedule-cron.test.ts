// 定时任务的频率规则：cron 解析、下次触发时间（时区、跨月、闰年、夏令时）。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextOccurrence, parseCron, timezoneOk } from "../schedule-cron.ts";

const at = (iso: string) => Date.parse(iso);

describe("parseCron", () => {
	it("认识通配、列表、区间、步长和月份星期名", () => {
		assert.equal(parseCron("* * * * *").ok, true);
		assert.equal(parseCron("*/15 9-17 * * MON-FRI").ok, true);
		assert.equal(parseCron("0,30 8,20 1-5 JAN-DEC 0,6").ok, true);
		const weekdays = parseCron("0 9 * * mon-fri");
		assert.equal(weekdays.ok, true);
		if (weekdays.ok) assert.deepEqual(weekdays.spec.weekdays, [1, 2, 3, 4, 5]);
	});

	it("认识常用简写", () => {
		for (const expr of ["@yearly", "@annually", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"])
			assert.equal(parseCron(expr).ok, true, expr);
		assert.equal(nextOccurrence("@hourly", at("2026-12-25T00:30:00Z"), "UTC"), at("2026-12-25T01:00:00Z"));
		assert.equal(nextOccurrence("@daily", at("2026-12-25T00:30:00Z"), "UTC"), at("2026-12-26T00:00:00Z"));
	});

	it("星期 7 也算星期日", () => {
		const result = parseCron("0 9 * * 7");
		assert.equal(result.ok, true);
		if (result.ok) assert.deepEqual(result.spec.weekdays, [0]);
	});

	it("写法不对时报错", () => {
		for (const expr of [
			"",
			"   ",
			"* * * *",
			"* * * * * *",
			"60 * * * *",
			"* 24 * * *",
			"* * 32 * *",
			"* * 0 * *",
			"* * * 13 *",
			"* * * 0 *",
			"* * * * 8",
			"*/0 * * * *",
			"5-1 * * * *",
			"abc * * * *",
			"@sometimes",
			"1,,2 * * * *",
			"1/ * * * *",
		])
			assert.equal(parseCron(expr).ok, false, expr);
	});
});

describe("nextOccurrence", () => {
	it("按本地时区算下一次，严格晚于给定时间", () => {
		// 上海时间 08:30 → 当天 09:00。
		assert.equal(
			nextOccurrence("0 9 * * *", at("2026-12-25T00:30:00Z"), "Asia/Shanghai"),
			at("2026-12-25T01:00:00Z"),
		);
		// 正好在 09:00 时，下一次是明天。
		assert.equal(
			nextOccurrence("0 9 * * *", at("2026-12-25T01:00:00Z"), "Asia/Shanghai"),
			at("2026-12-26T01:00:00Z"),
		);
	});

	it("每 15 分钟和区间列表", () => {
		assert.equal(nextOccurrence("*/15 * * * *", at("2026-12-25T00:00:00Z"), "UTC"), at("2026-12-25T00:15:00Z"));
		assert.equal(nextOccurrence("0 9-17/2 * * *", at("2026-12-25T09:30:00Z"), "UTC"), at("2026-12-25T11:00:00Z"));
		assert.equal(nextOccurrence("5,35 8 * * *", at("2026-12-25T08:05:00Z"), "UTC"), at("2026-12-25T08:35:00Z"));
	});

	it("月底没有那一天就跳到有它的月份", () => {
		// 2026 年 2 月没有 31 号。
		assert.equal(nextOccurrence("30 2 31 * *", at("2026-01-31T02:30:00Z"), "UTC"), at("2026-03-31T02:30:00Z"));
		// 小月 4 月也没有 31 号。
		assert.equal(nextOccurrence("0 0 31 * *", at("2026-03-31T00:00:00Z"), "UTC"), at("2026-05-31T00:00:00Z"));
	});

	it("闰年 2 月 29 日", () => {
		assert.equal(nextOccurrence("0 0 29 2 *", at("2026-01-01T00:00:00Z"), "UTC"), at("2028-02-29T00:00:00Z"));
		// 上海时间 0 点 = 前一天 16:00Z。
		assert.equal(
			nextOccurrence("0 0 29 2 *", at("2026-01-01T00:00:00Z"), "Asia/Shanghai"),
			at("2028-02-28T16:00:00Z"),
		);
	});

	it("星期几", () => {
		// 2026-12-25 是星期五，下一个星期一是 12-28。
		assert.equal(
			nextOccurrence("0 9 * * 1", at("2026-12-25T02:00:00Z"), "Asia/Shanghai"),
			at("2026-12-28T01:00:00Z"),
		);
	});

	it("日期和星期都写了：满足任一即可", () => {
		// 每月 1 号或每个星期一，0 点。
		const from = at("2026-12-25T00:00:00Z");
		assert.equal(nextOccurrence("0 0 1 * 1", from, "UTC"), at("2026-12-28T00:00:00Z"));
		assert.equal(nextOccurrence("0 0 1 * *", from, "UTC"), at("2027-01-01T00:00:00Z"));
		assert.equal(nextOccurrence("0 0 * * 1", from, "UTC"), at("2026-12-28T00:00:00Z"));
	});

	it("夏令时开始：不存在的时间往后顺延", () => {
		// 纽约 2026-03-08 02:30 不存在，顺延到 03:30（EDT，07:30Z）。
		assert.equal(
			nextOccurrence("30 2 * * *", at("2026-03-07T12:00:00Z"), "America/New_York"),
			at("2026-03-08T07:30:00Z"),
		);
		// 每天 9 点跨过夏令时仍是本地 9 点。
		assert.equal(
			nextOccurrence("0 9 * * *", at("2026-03-07T15:00:00Z"), "America/New_York"),
			at("2026-03-08T13:00:00Z"),
		);
	});

	it("夏令时结束：重复的时间只跑一次，取较早的那次", () => {
		// 纽约 2026-11-01 01:30 出现两次（05:30Z 和 06:30Z）。
		assert.equal(
			nextOccurrence("30 1 * * *", at("2026-11-01T04:00:00Z"), "America/New_York"),
			at("2026-11-01T05:30:00Z"),
		);
		// 第一次已经过了，下一次是第二天。
		assert.equal(
			nextOccurrence("30 1 * * *", at("2026-11-01T05:30:00Z"), "America/New_York"),
			at("2026-11-02T06:30:00Z"),
		);
	});

	it("时区不对或规则不对时返回 null", () => {
		assert.equal(nextOccurrence("* * * * *", at("2026-12-25T00:00:00Z"), "Mars/Base"), null);
		assert.equal(nextOccurrence("not cron", at("2026-12-25T00:00:00Z"), "UTC"), null);
	});

	it("时区名称检查", () => {
		assert.equal(timezoneOk("Asia/Shanghai"), true);
		assert.equal(timezoneOk("UTC"), true);
		assert.equal(timezoneOk("Mars/Base"), false);
	});
});
