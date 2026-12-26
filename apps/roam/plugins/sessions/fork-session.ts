// Create the sibling through the person's own Workspace reference: the normal Make, model and
// machine checks apply at the commit. Only the server relays the history, never the page.
import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	deny,
	type FacetHost,
	forbidden,
	type Host,
	invalid,
	isChordError,
	type MessageData,
	mayMake,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	sessionOf,
	sleep,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { ROOT_MAIN, SessionFork, SessionWorkspace } from "./contract.ts";
import { messages } from "./messages.ts";
import { HistoryTransfer } from "./own.ts";
import { AgentStore } from "./store.ts";

export function serveSessionFork(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionFork,
		({ session }, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const store = self.get(AgentStore, {});
			return {
				copy: async ({ name, conversation, entry }, ctx) => {
					const source = await ctx.get(Workspace, { workspace: session });
					const info = source.info.value;
					if (!info.present || !info.parent) throw forbidden("sessions: no source session");
					const workspace = info.parent;
					const parent = await ctx.get(Workspace, { workspace });
					const make = parent.makeWorkspace;
					if (!make || !parent.makes || !mayMake(parent.makes.value, SessionWorkspace))
						throw forbidden("sessions: cannot make sessions here");
					const [row] = (await store.desired.ofSession.page({ session }, 1, ctx)).items;
					if (!row || row.main !== conversation)
						throw invalid("args", "sessions: main conversation changed", {
							message: messages.message("revisionChanged"),
						});
					const [choice] = (
						await store.settings.one.page({ agentThing: row.agentThing, conversation: row.main }, 1, ctx)
					).items;
					const location = choice?.location ?? row.location;
					const transfer = crypto.randomUUID();
					const server = runtime.value.host;
					return server.root(async (root) => {
						const from = await root.get(HistoryTransfer, { session, transfer, conversation: row.main });
						// A busy source is refused before we make anything.
						let part = await from.read({ index: 0, through: entry }, root);
						// Opening a cold worker can take a while. Don't use stale sharing settings or a previous parent.
						const current = source.info.value;
						if (!current.present || current.parent !== workspace || current.private !== info.private)
							throw invalid("args", "sessions: source sharing or parent changed", {
								message: messages.message("revisionChanged"),
							});
						const made = await make(
							{
								kind: SessionWorkspace.name,
								name,
								input: {
									// Inherit the source's privacy, not the parent's new-session default.
									shared: !current.private,
									model: choice?.model === undefined ? row.model : choice.model,
									location: location === null ? null : { kind: "folder", location },
									opensWith: info.opensWith?.kind === "view" ? info.opensWith.view : null,
								},
							},
							ctx,
						);
						const copy = sessionOf(made.workspace);
						try {
							if (choice?.compaction) {
								const [agent] = (await store.desired.ofSession.page({ session: copy }, 1, ctx)).items;
								if (!agent) throw forbidden("sessions: missing copy agent");
								await store.setCompaction(
									{ agentThing: agent.agentThing, conversation: ROOT_MAIN, compaction: choice.compaction },
									ctx,
								);
							}
							const to = await root.get(HistoryTransfer, { session: copy, transfer, conversation: ROOT_MAIN });
							let index = 0;
							while (part !== null) {
								await to.stage(part, root);
								part = await from.read({ index: ++index, through: entry }, root);
							}
							await to.finish({ count: index }, root);
							return { session: copy };
						} catch (error) {
							await archiveUnfinished(server, workspace, copy).catch((cause) =>
								reportError("sessions: could not archive unfinished copy", cause),
							);
							throw error;
						}
					}, ctx);
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const refused = deny("sessions: copying requires Configure on the source session");
				if (principal.kind !== "person") return constant(refused);
				const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
				return self.derive([access.answer], ([answer]) =>
					answer?.ticks.includes("configure") && answer.ticks.includes("read") ? allow({}) : refused,
				);
			},
		},
	);
}

// A dropped connection can leave the result uncertain. Archive only the sibling we just made
// (recoverable), never permanently delete anything. A failed cold start can beat the made hook.
async function archiveUnfinished(server: Host<PiRoamPrincipal>, workspace: WorkspaceId, copy: SessionId) {
	await server.root(async (cleanup) => {
		const place = await cleanup.get(Workspace, { workspace });
		for (let delay = 20; ; delay *= 2) {
			try {
				await place.archiveWorkspace!({ workspace: copy, archived: true }, cleanup);
				return;
			} catch (cause) {
				const reason = isChordError(cause)
					? (cause.details as { message?: MessageData } | undefined)?.message?.key
					: undefined;
				if (reason !== "stillMaking" || delay > 1000) throw cause;
				await sleep(delay, cleanup);
			}
		}
	}, BACKGROUND_CONTEXT);
}
