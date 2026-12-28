import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	type Command,
	command,
	PublicIcon,
	type RouteShape,
	useCommand,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import {
	composerPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
	toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { BrowserTabName, BrowserTabs } from "./browser-tabs.tsx";
import {
	BROWSER_SWITCHES,
	BrowserToolsKind,
	isTabId,
	type TabId,
} from "./contract.ts";
import { BrowserPane } from "./contract.web.ts";
import { DraftBridge } from "./draft.tsx";
import { messages } from "./messages.ts";
import { Pane } from "./pane.tsx";
import { browserPlugin } from "./plugin.ts";
import {
	ACT_TOOL,
	CLOSE_TOOL,
	LIST_TOOL,
	OPEN_TOOL,
	READ_TOOL,
	REQUEST_USER_TOOL,
	SCREENSHOT_TOOL,
} from "./tool-names.ts";

// Only the opaque id belongs in the session URL, never a page address or access token.
const route: RouteShape<TabId | undefined> = {
	parse: ([tab, ...rest]) =>
		rest.length || (tab !== undefined && !isTabId(tab))
			? undefined
			: { value: tab, inner: [] },
	format: (tab) => (tab === undefined ? [] : [tab]),
};
const openBrowser: Command = {
	id: browserPlugin.id("open"),
	title: messages.message("openInBrowser"),
	icon: PublicIcon,
};
function Commands({ open, session }: SideCommandsProps<TabId | undefined>) {
	useCommand(openBrowser, () => open());
	return <BrowserTabs session={session} key={session} />;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: BrowserPane,
			title: messages.message("title"),
			icon: PublicIcon,
			component: Pane,
			route,
			commands: Commands,
			placement: "beside",
			tabs: "each",
			tabName: BrowserTabName,
			opens: "menu",
		}),
	]);
	composerPart(self, {
		part: browserPlugin.id("reference"),
		slot: "below",
		component: DraftBridge,
	});
	command(self, openBrowser);
	for (const [name, running, done] of [
		[OPEN_TOOL, "cardOpen", "cardOpened"],
		[READ_TOOL, "cardRead", "cardReadDone"],
		[ACT_TOOL, "cardAct", "cardActDone"],
		[SCREENSHOT_TOOL, "cardScreenshot", "cardScreenshotDone"],
		[LIST_TOOL, "cardList", "cardListDone"],
		[CLOSE_TOOL, "cardClose", "cardCloseDone"],
		[REQUEST_USER_TOOL, "cardRequestUser", "cardRequestedUser"],
	] as const) {
		toolCard(self, name, {
			describe: () => ({ kind: "tool", verb: messages.message(done) }),
			running: () => ({ kind: "tool", verb: messages.message(running) }),
		});
	}
	switchesPage(self, BrowserToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsTitle"),
		icon: PublicIcon,
		switches: BROWSER_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsNote"),
		labels: {
			open: {
				label: messages.message("toolOpen"),
				line: messages.message("toolOpenLine"),
			},
			read: {
				label: messages.message("toolRead"),
				line: messages.message("toolReadLine"),
			},
			act: {
				label: messages.message("toolAct"),
				line: messages.message("toolActLine"),
			},
			screenshot: {
				label: messages.message("toolScreenshot"),
				line: messages.message("toolScreenshotLine"),
			},
			list: { label: messages.message("toolList") },
			close: {
				label: messages.message("toolClose"),
				line: messages.message("toolCloseLine"),
			},
			request_user: {
				label: messages.message("toolRequestUser"),
				line: messages.message("toolRequestUserLine"),
			},
		},
	});
});
