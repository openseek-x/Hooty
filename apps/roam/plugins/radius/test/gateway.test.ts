// Where this Pi's Radius is: the gateway (the base's `radiusGateway`, the rule the Radius plugin and pi-ai's Radius
// provider share) is Hooty 云's by default, else `PI_ROAM_RADIUS_GATEWAY` as an `https:` origin or a loopback `http:`
// one, nothing else; the shell framing the Pi's page (`gateway.ts`) is Hooty 云's or Radius's own for theirs, else
// `PI_ROAM_RADIUS_SHELL` when it is an origin, else none.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";
import { radiusGateway } from "@earendil-works/pi-roam/v1/server";
import { shellOf } from "../gateway.ts";

/** Radius's own gateway. */
const DEFAULT_GATEWAY = "https://radius.pi.dev";

afterEach(() => {
	delete process.env.PI_ROAM_RADIUS_GATEWAY;
	delete process.env.PI_ROAM_RADIUS_SHELL;
});

describe("the gateway", () => {
	it("默认站点只保留本人的远程访问，自建网关可用原有功能", () => {
		assert.equal(radiusGateway(), "https://gw.hooty.dev");
		assert.equal(shellOf(radiusGateway()), "https://hooty.dev");
		assert.equal(HOOTY_CLOUD.isHooty(radiusGateway()), true);
		assert.equal(HOOTY_CLOUD.isHooty("https://gw.hooty.cn"), true);
		assert.equal(HOOTY_CLOUD.isHooty("https://gw.hooty.dev.example.com"), false);
		for (const key of ["sharing", "tools"] as const) {
			assert.equal(HOOTY_CLOUD.supports(key, "https://gw.hooty.cn"), false);
			assert.equal(HOOTY_CLOUD.supports(key, radiusGateway()), false);
			assert.equal(HOOTY_CLOUD.supports(key, "http://127.0.0.1:8480"), true);
		}
		assert.equal(HOOTY_CLOUD.supports("machines", radiusGateway()), true);
	});

	it("is Hooty 云's by default, an https: origin or a loopback http: one, and nothing else", () => {
		assert.equal(radiusGateway(), HOOTY_CLOUD.gateway);
		process.env.PI_ROAM_RADIUS_GATEWAY = "https://radius.example.com/some/path";
		assert.equal(radiusGateway(), "https://radius.example.com");
		process.env.PI_ROAM_RADIUS_GATEWAY = "http://127.0.0.1:8080";
		assert.equal(radiusGateway(), "http://127.0.0.1:8080");
		for (const refused of ["http://radius.example.com", "file:///etc/passwd", "not a url"]) {
			process.env.PI_ROAM_RADIUS_GATEWAY = refused;
			assert.throws(() => radiusGateway(), /PI_ROAM_RADIUS_GATEWAY/, `${refused} is refused`);
		}
	});
});

describe("the shell", () => {
	it("is Hooty 云's or Radius's own for theirs, else PI_ROAM_RADIUS_SHELL when it is an origin, else none", () => {
		assert.equal(shellOf(HOOTY_CLOUD.gateway), HOOTY_CLOUD.site);
		assert.equal(shellOf(DEFAULT_GATEWAY), "https://radius.earendil.com");
		assert.equal(shellOf("http://127.0.0.1:8080"), undefined);
		process.env.PI_ROAM_RADIUS_SHELL = "http://127.0.0.1:9090";
		assert.equal(shellOf("http://127.0.0.1:8080"), "http://127.0.0.1:9090");
		process.env.PI_ROAM_RADIUS_SHELL = "http://127.0.0.1:9090/path";
		assert.throws(() => shellOf("http://127.0.0.1:8080"), /PI_ROAM_RADIUS_SHELL/);
	});
});
