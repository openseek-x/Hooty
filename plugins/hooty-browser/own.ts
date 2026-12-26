// Server-only names of the browser plugin: its attach socket path and a tab's signed address.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { TabId } from "./contract.ts";
import { browserPlugin } from "./plugin.ts";

/** The attach socket's route prefix. */
export const ATTACH_PATH = browserPlugin.route("attach");

/** The socket path for `tab` in `session` (signed once by `Browsers.attach`). */
export function attachPath(session: SessionId, tab: TabId): string {
	return `${ATTACH_PATH}/${encodeURIComponent(session)}/${encodeURIComponent(tab)}`;
}

export const CHROME_PATH = browserPlugin.route("chrome-lease");
export function chromePreview() {
	return process.env.HOOTY_CHROME_BRIDGE_PREVIEW === "1";
}
export const VIEW_PATH = browserPlugin.route("view");
export const LOCAL_PATH = browserPlugin.route("local");

export const DOWNLOAD_PATH = browserPlugin.route("download");
export function downloadPath(session: SessionId, tab: TabId, id: string) {
	return `${DOWNLOAD_PATH}/${encodeURIComponent(session)}/${encodeURIComponent(tab)}/${encodeURIComponent(id)}`;
}
