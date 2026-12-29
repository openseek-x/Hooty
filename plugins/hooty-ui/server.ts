// 服务端：存“运行命令或发布前”是哪一档，登记审批请求的类型、通知要看的会话清单、手机自己回来的那段脚本，和发布文件。

import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	constant,
	defineFacet,
	deny,
	eq,
	forbidden,
	method,
	obj,
	opt,
	queries,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	OwnerAccess,
	PageHeadScripts,
	SessionAccess,
	serveRequestTypes,
	serveSelections,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { BACK_IN } from "./back-in.ts";
import { removeBotSession, serveBots } from "./bot-server.ts";
import {
	type Choice,
	CommandApproval,
	CommandMode,
	DEFAULT_MODE,
	MODES,
	type Mode,
	SessionMode,
	ToolApproval,
} from "./guard.ts";
import { messages } from "./messages.ts";
import { hooty } from "./plugin.ts";
import { PublishApproval } from "./publishing.ts";
import { servePublishedPage, servePublishing } from "./publishing-server.ts";
import { MobileResults, RecentSessions } from "./recent-sessions.ts";
import { serveSchedules } from "./schedule-server.ts";

/** 全局一行，另按会话保存明确选择的档位。 */
const Settings = hooty.table("settings", {
	version: 1,
	columns: { name: str(), value: str() },
	key: ["name"],
});
const MODE = "command-mode";
const sessionKey = (session: SessionId) => `${MODE}/${session}`;

export const SettingsStore = hooty.local("settings-store", {
	version: 2,
	params: {},
	members: {
		values: queries(obj({ value: str() }), { of: obj({ name: str() }) }),
		set: method(obj({ session: opt(SessionId), value: str() })),
	},
});

export default defineFacet((host, self) => {
	serveRequestTypes(self, [CommandApproval, ToolApproval, PublishApproval]);
	servePublishing(host);
	servePublishedPage(host);
	serveSchedules(host);
	serveBots(host);

	serveSelections(host, [RecentSessions, MobileResults]);
	self.contribute(PageHeadScripts, { source: BACK_IN, when: "signedOut" });
	self.contribute(SessionRemoved, async (session, ctx) => {
		await removeBotSession(session, ctx);
		await (await ctx.get(SettingsStore, {})).set({ session, value: "inherit" }, ctx);
	});
	host.serve(SettingsStore, (_params, own) => {
		const rows = own.table(Settings);
		const things = own.get(Things, {});
		const write = (name: string, value: string, ctx: Context) =>
			own.tx(async (tx) => {
				if (value === "inherit") tx.delete(rows, { name });
				else tx.put(rows, { name, value });
				return null;
			}, ctx);
		return {
			values: own.queries(
				rows,
				{ reads: ["value"], map: ({ value }) => ({ value }) },
				{ of: ({ name }: { name: string }) => query(Settings).where((row) => eq(row.name, name)) },
			),
			set: async ({ session, value }, ctx) => {
				if (session === undefined) return write(MODE, value, ctx);
				const name = sessionKey(session);
				await write(name, value, ctx);
				// 删除回调可能先于这次写入。提交后再查一次，归档中的会话仍保留设置。
				if (value !== "inherit") {
					const found = await things.archivedOf({ workspaces: [session] }, BACKGROUND_CONTEXT);
					if (found.length === 0) await write(name, "inherit", BACKGROUND_CONTEXT);
				}
				return null;
			},
		};
	});
	host.serve(
		CommandMode,
		(_params, principal, _admitted, own) => {
			const store = own.get(SettingsStore, {});
			const row = own.liveQuery(store.values.of, { name: MODE }, { first: 1 });
			// 只有人能是主人：会话里的 AI 改不了自己头上的这道关。
			const owner =
				principal.kind === "person" ? own.get(OwnerAccess, { callerKey: callerKey(principal) }) : undefined;
			return {
				mode: own.derive([row], ([{ rows }]) => modeOf(rows[0]?.value)),
				editable: owner === undefined ? constant(false) : own.derive([owner.owner], ([is]) => is),
				setMode: async ({ mode }, ctx) => {
					if (owner?.owner.value !== true)
						throw forbidden("hooty: only an owner changes the command mode", {
							message: messages.message("askOwnerOnly"),
						});
					await store.set({ value: mode }, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "person" || principal.kind === "worker" || principal.kind === "server"
						? allow({})
						: deny("hooty: sign in first"),
				),
		},
	);
	host.serve(
		SessionMode,
		({ session }, principal, _admitted, own) => {
			const store = own.get(SettingsStore, {});
			const name = sessionKey(session);
			const global = own.liveQuery(store.values.of, { name: MODE }, { first: 1 });
			const row = own.liveQuery(store.values.of, { name }, { first: 1 });
			const defaultMode = own.derive([global], ([{ rows }]) => modeOf(rows[0]?.value));
			const choice = own.derive([row], ([{ rows }]): Choice => (rows[0] ? modeOf(rows[0].value) : "inherit"));
			const editable =
				principal.kind === "person"
					? own.get(OwnerAccess, { callerKey: callerKey(principal) }).owner
					: constant(false);
			return {
				defaultMode,
				choice,
				editable,
				mode: own.derive([choice, defaultMode], ([picked, fallback]) => (picked === "inherit" ? fallback : picked)),
				setMode: async ({ mode }, ctx) => {
					if (!editable.value)
						throw forbidden("hooty: only an owner changes the session mode", {
							message: messages.message("askOwnerOnly"),
						});
					await store.set({ session, value: mode }, ctx);
					return null;
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				if (principal.kind === "person") {
					const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
					return self.derive([answer], ([given]) => (given ? allow({}) : deny("hooty: no session access")));
				}
				return constant(
					principal.kind === "server" || (principal.kind === "worker" && principal.session === session)
						? allow({})
						: deny("hooty: this worker cannot access another session"),
				);
			},
		},
	);
});

/** 没设置用默认值，无法识别的设置不能扩大权限。 */
function modeOf(value: string | undefined): Mode {
	return value === undefined ? DEFAULT_MODE : (MODES.find((mode) => mode === value) ?? "read-only");
}
