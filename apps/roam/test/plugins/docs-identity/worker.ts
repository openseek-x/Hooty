// Read only the identity section of the short conversation in the docs switch test. Never serve a page.

import { allow, constant, defineFacet, deny, until } from "@earendil-works/pi-roam/v1";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { DocsIdentity } from "./contract.ts";

export default defineFacet((host) => {
	host.serve(
		DocsIdentity,
		(_params, _principal, _admitted, self) => {
			const harnesses = self.registry(SessionHarness);
			return {
				changes: async (ctx) => {
					const harness = (await until(harnesses, (value) => value !== undefined, ctx))!;
					const root = await harness.durable.root(ctx);
					const { items } = await root.entries({ order: "ascending" }, 50, undefined, ctx);
					return items.flatMap(({ kind, model }) => {
						const message = model?.[0];
						if (kind !== "pi.system" || message?.role !== "system") return [];
						const identity = message.sections?.identity;
						return identity === undefined ? [] : [identity];
					});
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("test server only")) },
	);
});
