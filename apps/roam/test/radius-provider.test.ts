// pi-ai's Radius provider as the base loads it (`loadProvider("radius")`): pi-ai refuses a Radius credential another
// gateway issued, and the base reads one that records no gateway (every one from before pi-ai recorded it) as the
// Radius's own gateway's, since the base used only that one then. So at any other gateway, Hooty 云's included, such a
// credential is refused (sign in again) by refresh, request auth and the catalog refresh, and its tokens go nowhere; at
// Radius's own it works as before. Hooty 云 issues no API key, so there one (Radius's own) is never used either.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createModels, InMemoryCredentialStore, type OAuthCredential, type Provider } from "@earendil-works/pi-ai";
import { loadProvider } from "@earendil-works/pi-roam/v1/server";

/** A gateway on this machine that nothing serves: no request may reach it. */
const CUSTOM_GATEWAY = "http://127.0.0.1:9";

/** A credential from before pi-ai recorded the issuing gateway. */
const UNRECORDED: OAuthCredential = {
	type: "oauth",
	access: "secret-access",
	refresh: "secret-refresh",
	expires: Date.now() + 60 * 60_000,
};

const nativeFetch = globalThis.fetch;
let requests: string[] = [];

beforeEach(() => {
	requests = [];
	globalThis.fetch = async (input) => {
		requests.push(String(input instanceof Request ? input.url : input));
		throw new Error("no request expected");
	};
});

afterEach(() => {
	globalThis.fetch = nativeFetch;
	delete process.env.PI_ROAM_RADIUS_GATEWAY;
	delete process.env.RADIUS_API_KEY;
});

async function radius(): Promise<Provider> {
	const provider = await loadProvider("radius");
	assert.ok(provider?.auth.oauth);
	return provider;
}

describe("the Radius provider's credentials", () => {
	it("with another gateway configured, refuses one that records no gateway without sending it", async () => {
		process.env.PI_ROAM_RADIUS_GATEWAY = CUSTOM_GATEWAY;
		const oauth = (await radius()).auth.oauth!;

		await assert.rejects(oauth.toAuth(UNRECORDED), /Sign in to Radius again/);
		await assert.rejects(oauth.refresh(UNRECORDED, AbortSignal.timeout(5_000)), /Sign in to Radius again/);
		assert.deepEqual(await oauth.toAuth({ ...UNRECORDED, gateway: CUSTOM_GATEWAY }), { apiKey: "secret-access" });
		assert.deepEqual(requests, []);
	});

	it("with another gateway configured, refuses one that records no gateway for the catalog refresh", async () => {
		process.env.PI_ROAM_RADIUS_GATEWAY = CUSTOM_GATEWAY;
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("radius", async () => UNRECORDED);
		const models = createModels({ credentials });
		models.setProvider(await radius());

		const result = await models.refresh({ providers: ["radius"] });

		assert.match(result.errors.get("radius")?.message ?? "", /Sign in to Radius again/);
		assert.deepEqual(requests, []);
	});

	it("默认连 Hooty 云时，官方发的登录和 API 密钥都不会被送过去", async () => {
		const provider = await radius();
		await assert.rejects(provider.auth.oauth!.toAuth(UNRECORDED), /Sign in to Radius again/);
		await assert.rejects(
			provider.auth.oauth!.refresh(UNRECORDED, AbortSignal.timeout(5_000)),
			/Sign in to Radius again/,
		);

		process.env.RADIUS_API_KEY = "secret-from-the-environment";
		for (const credential of [UNRECORDED, { type: "api_key", key: "secret-key" } as const, undefined]) {
			const credentials = new InMemoryCredentialStore();
			if (credential !== undefined) await credentials.modify("radius", async () => credential);
			const models = createModels({ credentials });
			models.setProvider(provider);
			await models.refresh({ providers: ["radius"] });
		}
		assert.deepEqual(requests, []);
	});

	it("at Radius's own gateway, uses one that records no gateway as before", async () => {
		process.env.PI_ROAM_RADIUS_GATEWAY = "https://radius.pi.dev";
		const oauth = (await radius()).auth.oauth!;
		assert.deepEqual(await oauth.toAuth(UNRECORDED), { apiKey: "secret-access" });
	});
});
