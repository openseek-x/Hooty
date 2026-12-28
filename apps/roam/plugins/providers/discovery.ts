// Only fields that can describe a model travel from a directory to the page. Credentials, routes and prices don't.
import { arr, bool, int, method, obj, opt, Server, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { CompatibleApi, ConfigRevision, type ProviderId } from "./contract.ts";
import { providersPlugin } from "./plugin.ts";

const Candidate = obj({
	id: str(),
	name: opt(str()),
	contextWindow: opt(int({ min: 1 })),
	maxTokens: opt(int({ min: 1 })),
	reasoning: opt(bool()),
	images: opt(bool()),
});
export type Candidate = Static<typeof Candidate>;

const ReferenceModel = obj({
	provider: str(),
	api: str(),
	id: str(),
	name: str(),
	contextWindow: int(),
	maxTokens: int(),
	reasoning: bool(),
	images: bool(),
});
export type ReferenceModel = Static<typeof ReferenceModel>;

/** A person's make (empty provider) or Settings. Only a make takes a destination and a key from the page. */
export const Discovery = providersPlugin.remote("compatible-discovery", {
	version: 1,
	params: { workspace: WorkspaceId, provider: str<ProviderId | "">({ max: 200 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { library: arr(ReferenceModel) },
	methods: {
		prepare: method(
			obj({
				api: CompatibleApi,
				baseUrl: str({ min: 1, max: 2000 }),
				key: str({ min: 1, max: 65536 }),
				list: bool(),
			}),
			obj({ attempt: AttemptId, models: arr(Candidate) }),
		),
		discover: method(obj({ revision: ConfigRevision }), arr(Candidate)),
	},
});
