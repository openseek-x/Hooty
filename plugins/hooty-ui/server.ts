// 服务端：存“运行命令或发布前”是哪一档，登记审批请求的类型、通知要看的会话清单、手机自己回来的那段脚本，和发布文件。

import {
	allow,
	constant,
	defineFacet,
	deny,
	eq,
	forbidden,
	method,
	obj,
	queries,
	query,
	str,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	OwnerAccess,
	PageHeadScripts,
	serveRequestTypes,
	serveSelections,
	SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import { BACK_IN } from "./back-in.ts";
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
import { RecentSessions } from "./recent-sessions.ts";
import { serveSchedules } from "./schedule-server.ts";

/** 全局一行，另按会话保存明确选择的档位。 */
const Settings = hooty.table("settings", {
	version: 1,
	columns: { name: str(), value: str() },
	key: ["name"],
});
const MODE = "command-mode";

const SettingsStore = hooty.local("settings-store", {
	version: 1,
	params: {},
	members: {
		values: queries(obj({ value: str() }), { of: obj({ name: str() }) }),
		set: method(obj({ name: str(), value: str() })),
	},
});

export default defineFacet((host, self) => {
	serveRequestTypes(self, [CommandApproval, ToolApproval, PublishApproval]);
	servePublishing(host);
	servePublishedPage(host);
	serveSchedules(host);
	serveSelections(host, [RecentSessions]);
	self.contribute(PageHeadScripts, { source: BACK_IN, when: "signedOut" });
	host.serve(SettingsStore, (_params, own) => {
		const rows = own.table(Settings);
		return {
			values: own.queries(
				rows,
				{ reads: ["value"], map: ({ value }) => ({ value }) },
				{ of: ({ name }: { name: string }) => query(Settings).where((row) => eq(row.name, name)) },
			),
			set: (row, ctx) =>
				own.tx(async (tx) => {
					if (row.value === "inherit") tx.delete(rows, { name: row.name });
					else tx.put(rows, row);
					return null;
				}, ctx),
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
					await store.set({ name: MODE, value: mode }, ctx);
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
			const name = `${MODE}/${session}`;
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
					await store.set({ name, value: mode }, ctx);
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
