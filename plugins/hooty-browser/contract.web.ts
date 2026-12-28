// The browser plugin's page contract: the side entry token another page part can open.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { TabId } from "./contract.ts";

/** The plugin's names on the page. */
const browserWeb = plugin("hooty.browser");

/** 每个网页对应一个工作区标签；没有页面编号时显示浏览器起始页。 */
export const BrowserPane = browserWeb.sidePart<TabId | undefined>("pane");
