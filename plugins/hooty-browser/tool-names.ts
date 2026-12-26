// The agents' browser tools' installed names: named under the browser tools kind (`hooty.browser.tools`), beside its
// own make, config and switch, for the worker facet that installs them and the web facet whose cards draw their calls.
// Data only.

import { agentKind, agentTool } from "@earendil-works/pi-roam/v1";
import { BrowserToolsKind } from "./contract.ts";

/** The tools' namespace: the browser tools kind's. */
export const BROWSER_TOOLS = agentKind(BrowserToolsKind.name);

/** `hooty__browser__tools__open`: open a page in the task's temporary profile. */
export const OPEN_TOOL = agentTool(BrowserToolsKind.name, "open");

/** `hooty__browser__tools__read`: a page's readable text and interactive elements. */
export const READ_TOOL = agentTool(BrowserToolsKind.name, "read");

/** `hooty__browser__tools__act`: one action on a page the task may use. */
export const ACT_TOOL = agentTool(BrowserToolsKind.name, "act");

/** `hooty__browser__tools__screenshot`: a JPEG screenshot of a page. */
export const SCREENSHOT_TOOL = agentTool(BrowserToolsKind.name, "screenshot");

/** `hooty__browser__tools__list`: the pages the task may use. */
export const LIST_TOOL = agentTool(BrowserToolsKind.name, "list");

/** `hooty__browser__tools__close`: close a page the task opened. */
export const CLOSE_TOOL = agentTool(BrowserToolsKind.name, "close");

/** `hooty__browser__tools__request_user`: pause and ask the person to step in. */
export const REQUEST_USER_TOOL = agentTool(
	BrowserToolsKind.name,
	"request_user",
);
