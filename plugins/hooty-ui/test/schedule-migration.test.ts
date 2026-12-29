// 用旧定义写入并关闭真实数据库，再以新版定义验证默认范围和任务数据。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	epochOf,
	type Facet,
	type Host,
	method,
	obj,
	openStore,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { hooty } from "../plugin.ts";
import { ScheduleTable, ScheduleTableV1 } from "../schedule-server.ts";

const probe = hooty.local("schedule-store", { version: 1, params: {}, members: { check: method(obj({}), str()) } });
const oldRow = {
	id: "legacy",
	owner: ids.person("original"),
	name: "日报",
	prompt: "记录进度",
	cron: "0 9 * * *",
	timezone: "UTC",
	mode: "same",
	place: PI_WORKSPACE,
	session: "original-session",
	enabled: true,
	nextRunAt: epochOf(4000),
	createdAt: epochOf(1),
	updatedAt: epochOf(2),
	lastScheduledFor: epochOf(3),
	lastStatus: "failed",
	lastStartedAt: epochOf(3),
	lastSession: "original-session",
	lastError: "previous",
} as const;

const previous = defineFacet((host) =>
	host.serve(probe, (_params, self) => {
		const rows = self.table(ScheduleTableV1);
		return {
			check: (_input, ctx) =>
				self.tx((tx) => {
					tx.put(rows, oldRow);
					return "saved";
				}, ctx),
		};
	}),
);
const current = defineFacet((host) =>
	host.serve(probe, (_params, self) => {
		const rows = self.table(ScheduleTable);
		return {
			check: (_input, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { id: oldRow.id });
					assert.deepEqual(row, { ...oldRow, scope: "owner" });
					return "read";
				}, ctx),
		};
	}),
);

async function check(path: string, facet: Facet<PiRoamPrincipal>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host: Host<PiRoamPrincipal> = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: hooty.name, facet }], context);
		return await (await host.get(probe, {}, context)).check({}, context);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("任务表升级保留计划、会话和错误记录，旧任务仍受所有者限制", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hooty-migration-"));
	try {
		const path = join(dir, "schedules.db");
		assert.equal(await check(path, previous), "saved");
		assert.equal(await check(path, current), "read");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
