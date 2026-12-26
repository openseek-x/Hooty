import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { serveAttach } from "./attach.ts";
import { BROWSER_SWITCHES, BrowserToolsKind } from "./contract.ts";
import { serveHost } from "./host/browser-host.ts";
import { browserPlugin } from "./plugin.ts";
import { serveBrowsers, serveBrowserTools } from "./server-browsers.ts";

const Switches = browserPlugin.thingValue(
	BrowserToolsKind,
	"switches",
	switchesValue(BROWSER_SWITCHES),
);

export default defineFacet((host) => {
	serveToolSwitches(host, BrowserToolsKind, BROWSER_SWITCHES, Switches);
	serveHost(host);
	serveBrowsers(host);
	serveBrowserTools(host);
	serveAttach(host);
});
