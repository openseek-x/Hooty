// The docs switch test reads the identity section on its worker, independently of the redacted transcript.

import { arr, method, nullable, obj, plugin, Session, SessionId, str } from "@earendil-works/pi-roam/v1";

/** The test server alone can ask for the root conversation's identity changes. */
export const DocsIdentity = plugin("roam-test-docs-identity").remote("identity", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { changes: method(undefined, arr(nullable(str()))) },
});
