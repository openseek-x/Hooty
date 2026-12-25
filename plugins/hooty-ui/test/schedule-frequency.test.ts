// 定时任务的简单频率：常用的“每小时 / 每天 / 工作日 / 每周 / 每月”和 cron 表达式互相转换。
import assert from "node:assert/strict";
import { it } from "node:test";
import { clockText, cronOf, frequencyOf, withKind } from "../schedule-frequency.ts";

it("常用频率都能转成 cron，再读回来不变", () => {
	const cases = [
		{ kind: "hourly", minute: 0 },
		{ kind: "hourly", minute: 15 },
		{ kind: "daily", hour: 9, minute: 0 },
		{ kind: "daily", hour: 23, minute: 59 },
		{ kind: "weekdays", hour: 8, minute: 30 },
		{ kind: "weekly", weekday: 1, hour: 9, minute: 0 },
		{ kind: "weekly", weekday: 0, hour: 9, minute: 0 },
		{ kind: "weekly", weekday: 6, hour: 18, minute: 45 },
		{ kind: "monthly", day: 1, hour: 0, minute: 0 },
		{ kind: "monthly", day: 31, hour: 12, minute: 5 },
	] as const;
	for (const frequency of cases) {
		const cron = cronOf(frequency);
		assert.deepEqual(frequencyOf(cron), frequency, cron);
	}
});

it("转出来的 cron 是标准五段", () => {
	assert.equal(cronOf({ kind: "hourly", minute: 15 }), "15 * * * *");
	assert.equal(cronOf({ kind: "daily", hour: 9, minute: 0 }), "0 9 * * *");
	assert.equal(cronOf({ kind: "weekdays", hour: 8, minute: 30 }), "30 8 * * 1-5");
	assert.equal(cronOf({ kind: "weekly", weekday: 1, hour: 9, minute: 0 }), "0 9 * * 1");
	assert.equal(cronOf({ kind: "weekly", weekday: 0, hour: 9, minute: 0 }), "0 9 * * 0");
	assert.equal(cronOf({ kind: "monthly", day: 31, hour: 12, minute: 5 }), "5 12 31 * *");
	assert.equal(cronOf({ kind: "custom", cron: "0 9 * * 1,3" }), "0 9 * * 1,3");
});

it("手写或别的写法认成对应频率，认不出的当自定义原样保留", () => {
	assert.deepEqual(frequencyOf("0 9 * * 7"), { kind: "weekly", weekday: 0, hour: 9, minute: 0 });
	assert.deepEqual(frequencyOf("30 8 * * MON-FRI"), { kind: "weekdays", hour: 8, minute: 30 });
	assert.deepEqual(frequencyOf("@daily"), { kind: "daily", hour: 0, minute: 0 });
	assert.deepEqual(frequencyOf("0 9 * * 1,3"), { kind: "custom", cron: "0 9 * * 1,3" });
	assert.deepEqual(frequencyOf("*/5 * * * *"), { kind: "custom", cron: "*/5 * * * *" });
	assert.deepEqual(frequencyOf("0 9 1 6 *"), { kind: "custom", cron: "0 9 1 6 *" });
	assert.deepEqual(frequencyOf("0 9 * * * *"), { kind: "custom", cron: "0 9 * * * *" });
	assert.deepEqual(frequencyOf("nope"), { kind: "custom", cron: "nope" });
});

it("钟点写成两位数", () => {
	assert.equal(clockText(9, 5), "09:05");
	assert.equal(clockText(0, 0), "00:00");
	assert.equal(clockText(23, 59), "23:59");
});

it("换频率时保留已经选好的时间，从每小时或自定义换过来用 9:00", () => {
	assert.deepEqual(withKind({ kind: "daily", hour: 18, minute: 30 }, "weekly"), {
		kind: "weekly",
		weekday: 1,
		hour: 18,
		minute: 30,
	});
	assert.deepEqual(withKind({ kind: "weekly", weekday: 5, hour: 8, minute: 0 }, "monthly"), {
		kind: "monthly",
		day: 1,
		hour: 8,
		minute: 0,
	});
	assert.deepEqual(withKind({ kind: "weekly", weekday: 5, hour: 8, minute: 0 }, "daily"), {
		kind: "daily",
		hour: 8,
		minute: 0,
	});
	assert.deepEqual(withKind({ kind: "hourly", minute: 15 }, "daily"), {
		kind: "daily",
		hour: 9,
		minute: 15,
	});
	assert.deepEqual(withKind({ kind: "custom", cron: "*/5 * * * *" }, "hourly"), {
		kind: "hourly",
		minute: 0,
	});
	assert.deepEqual(withKind({ kind: "daily", hour: 9, minute: 0 }, "custom"), {
		kind: "custom",
		cron: "0 9 * * *",
	});
});
