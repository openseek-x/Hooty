// The Radius plugin's `PiRelay` (`PiRelays`): which Pi a Radius server id names for this Pi's sign-in, for the desktop
// apps' `pi-look-up`. A Pi's id at Radius is its server id, a UUID (the Pi makes its own, `remote.ts`). The relay knows
// the Pis the sign-in's listing has, the owner's own and those shared with the owner, in any organization; listed
// twice, the first wins (the owner's own come first). An id the listing doesn't have (also while Radius offers the
// account no Pi) is not known here: another relay may know it. Where Radius can't be asked, any UUID may be its own:
// signed out the answer is `signedOut`, and while the listing can't be read (unreachable, failing, an answer of another
// shape) `unreachable`.

import { checkValue, contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { PiRelays } from "@earendil-works/pi-roam/v1/server";
import { RadiusAccountSignIn, withPiAccess } from "./account-sign-in.ts";
import { RadiusServerId } from "./contract.ts";
import { radiusPlugin } from "./plugin.ts";
import { listPis } from "./radius-api.ts";

/** Contributes the Radius plugin's `PiRelay` on `host`. */
export function servePiRelay(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, radiusPlugin.id("pi-relay"), (self) => {
		const signIn = self.get(RadiusAccountSignIn, {});
		self.contribute(PiRelays, {
			lookUp: async (pi, context) => {
				if (checkValue(RadiusServerId, pi) !== undefined) return undefined;
				const relay = radiusPlugin.name;
				const result = await withPiAccess(signIn, context, async (access) => ({
					kind: "listing" as const,
					access,
					listing: await listPis(access, context),
				})).catch((error: unknown) => {
					if (context.abortSignal?.aborted) throw error;
					return { kind: "unreachable" } as const;
				});
				if (result.kind !== "listing") return { kind: result.kind, relay };
				const { access, listing } = result;
				const listed = listing.kind === "pis" ? listing.pis.find(({ server }) => server === pi) : undefined;
				if (listed === undefined) return undefined;
				// As `radius-pis` names it (a Pi of the owner's own lists no organization: the sign-in's): the apps key
				// their windows on these.
				const organization = listed.organization?.id ?? access.organization;
				return { kind: "pi", relay, pi: { gateway: access.gateway, organization, server: pi } };
			},
		});
	});
}
