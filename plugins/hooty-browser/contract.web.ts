// The browser plugin's page contract: the side entry token another page part can open.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { TabId } from "./contract.ts";

/** The plugin's names on the page. */
const browserWeb = plugin("hooty.browser");

/** The Browser pane, a side entry of `SessionParts` showing one tab (none: the newest). */
export const BrowserPane = browserWeb.sidePart<TabId | undefined>("pane");
