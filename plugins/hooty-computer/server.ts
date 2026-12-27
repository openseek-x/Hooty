import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
	givesTo,
	RolePersons,
	ServerRuntime,
	WorkspaceChanges,
} from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ComputerTools, verbs, WorkerDesk } from "./contract.ts";
import { Desk, scopeOf } from "./host/desk.ts";
import { bindDesktop, takeDesktop } from "./host/desktop.ts";
import { runtime } from "./host/runtime.ts";
import { computer } from "./plugin.ts";

const offered = new Set<string>(verbs);
// native 只走 mac 方法；旧的逐项请求只有隔离测试启用 pilot 时才经 Worker 开放。
const enabled = new Set<string>(
	verbs.map(String).filter((verb) => verb !== "native"),
);
if (offered.has("pilot")) enabled.add("native");
const switches = computer.thingValue(
	ComputerTools,
	"switches",
	switchesValue(verbs),
);
const yes: Admission<Record<string, never>> = allow({});
const no: Admission<Record<string, never>> = deny(
	"computer: private local owner only",
);
// Intentionally reject multi-user servers until shared workspaces have a separate policy.
function admitted(
	{ session }: { session: SessionId },
	who: PiRoamPrincipal,
	self: AdmitSelf,
) {
	if (who.kind !== "worker" || who.session !== session) return constant(no);
	const people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
	const present = givesTo(self, session, { kind: "agent", session });
	return self.derive([people, present], ([ids, access]) =>
		ids.length === 1 && Object.hasOwn(access, session) ? yes : no,
	);
}
export default defineFacet((host) => {
	// Claim only during facet registration. Chord activates the service later.
	let launch = takeDesktop();
	serveToolSwitches(host, ComputerTools, verbs, switches);
	host.serve(runtime, { compose: (rows) => rows[0]?.value ?? null });
	contribute(host, computer.id("service"), (self) => {
		const desk = new Desk(self.registry(ServerRuntime).value.dataDir);
		self.contribute(runtime, desk);
		self.contribute(WorkspaceChanges, {
			owner: computer.name,
			leaving: ({ workspace, kind }) => {
				if (kind === SessionWorkspace.name) desk.endSession(workspace, false);
			},
			changed: async ({ change, workspaces }) => {
				if (change !== "removed") return;
				for (const { workspace, kind } of workspaces)
					if (kind === SessionWorkspace.name) desk.endSession(workspace, true);
			},
		});
		// Removing a guest later must not silently resurrect the previous app grant.
		const people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
		// RolePersons isn't live during activation. Read the current identity
		// on demand, never use an old cached value for directory authorization.
		let principal: string | undefined;
		bindDesktop(
			launch,
			desk,
			self.registry(ServerRuntime).value.dataDir,
			() => {
				const ids = people.value;
				principal = ids.length === 1 ? String(ids[0]) : undefined;
				return principal;
			},
		);
		launch = undefined;
		self.on(people, ({ value }) => {
			const next = value.length === 1 ? String(value[0]) : undefined;
			if (!next || (principal !== undefined && next !== principal))
				desk.revoke();
			principal = next;
		});
		self.open(
			async () => desk,
			(resource) => resource.dispose(),
		);
	});
	host.serve(
		WorkerDesk,
		({ session, worker }, _who, _a, self) => {
			const desk = self.registry(runtime).value;
			if (!desk) throw forbidden("computer: offline");
			const active = new Map<string, string>();
			const key = (run: string) => `${worker}:${run}`;
			self.open(
				async () => null,
				() => {
					for (const [scope, id] of active) desk.end(scope, id);
					active.clear();
				},
			);
			return {
				host: constant(desk.hosted),
				begin: async ({ conversation, run }) => {
					const scope = scopeOf(session, conversation);
					if (active.has(scope) || !desk.begin(scope, key(run)))
						throw forbidden("computer: another run is active");
					active.set(scope, key(run));
					return null;
				},
				finish: async ({ conversation, run }) => {
					const scope = scopeOf(session, conversation);
					if (active.get(scope) === key(run)) {
						desk.end(scope, key(run));
						active.delete(scope);
					}
					return null;
				},
				invoke: async ({ conversation, run, call }, ctx) => {
					if (!enabled.has(call.op)) return { status: "unsupported" };
					const scope = scopeOf(session, conversation);
					if (active.get(scope) !== key(run)) return { status: "stopped" };
					const cancel = () => desk.end(scope, key(run));
					if (ctx.abortSignal?.aborted) return { status: "stopped" };
					ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
					try {
						if (call.op === "status" && (offered.has("native") || offered.has("pilot")))
							return await desk.nativeStatus(scope, key(run));
						return await desk.invoke(scope, key(run), call);
					} finally {
						ctx.abortSignal?.removeEventListener("abort", cancel);
					}
				},
				mac: async ({ conversation, run, request }, ctx) => {
					const scope = scopeOf(session, conversation);
					if (active.get(scope) !== key(run) || ctx.abortSignal?.aborted)
						return { status: "stopped" };
					const cancel = () => desk.end(scope, key(run));
					ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
					try {
						return await desk.mac(scope, key(run), request);
					} finally {
						ctx.abortSignal?.removeEventListener("abort", cancel);
					}
				},
			};
		},
		{ admit: (p, who, self) => admitted(p, who, self) },
	);
});
