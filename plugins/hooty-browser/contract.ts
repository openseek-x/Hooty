// The browser plugin's contract: its ids, wire schemas, remote objects and the agent tools' switches.
// Data only; every facet imports it.

import {
	arr,
	type Brand,
	bool,
	type Contract,
	EpochMs,
	int,
	listOf,
	lit,
	method,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	type ThingKind,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	ConversationKey,
	toolSwitches,
} from "@earendil-works/pi-roam/v1/harness";
import { browserPlugin } from "./plugin.ts";

/** A tab's id, unique for this browser host and never reused. */
export type TabId = Brand<string, "hooty.browser.tab">;
export const TabId = str<TabId>({
	min: 1,
	max: 64,
	pattern: "^[A-Za-z0-9_-]+$",
});

/** Which browser environment a tab runs in. */
export const ProfileKind = oneOf(
	"personal",
	"task",
	"named",
	"connected-chrome",
);
export type ProfileKind = Static<typeof ProfileKind>;

/** Who currently owns input on a tab. */
export const ControlHolder = oneOf("user", "agent", "none");
export type ControlHolder = Static<typeof ControlHolder>;

/** A tab's lifecycle state. */
export const TabState = oneOf(
	"starting",
	"ready",
	"paused",
	"crashed",
	"closed",
);
export type TabState = Static<typeof TabState>;

/** Who opened a tab. */
export const CreatedBy = oneOf("person", "agent");
export type CreatedBy = Static<typeof CreatedBy>;

/** A rectangle in CSS pixels, relative to the page's viewport. */
export const Rect = obj({ x: int(), y: int(), width: int(), height: int() });
export type Rect = Static<typeof Rect>;

/** A JavaScript dialog the page is waiting on. */
export const DialogInfo = obj({
	request: str(),
	kind: oneOf("alert", "confirm", "prompt", "beforeunload"),
	message: str(),
	defaultPrompt: opt(str()),
});
export type DialogInfo = Static<typeof DialogInfo>;

/** A file chooser the page is waiting on. */
export const FileChooserInfo = obj({
	request: str(),
	mode: str(),
	multiple: bool(),
	accept: opt(str()),
});
export type FileChooserInfo = Static<typeof FileChooserInfo>;

/** One download in a profile. */
export const DownloadInfo = obj({
	id: str(),
	filename: str(),
	url: str(),
	state: oneOf("inProgress", "completed", "canceled"),
	receivedBytes: int(),
	totalBytes: int(),
	done: bool(),
	blocked: opt(bool()),
});
export type DownloadInfo = Static<typeof DownloadInfo>;

export const ReviewInfo = obj({
	request: str(),
	label: str(),
	origin: str(),
	manual: bool(),
	expires: int(),
});
export type ReviewInfo = Static<typeof ReviewInfo>;
/** A tab as the page and the agent tools see it. */
export const BrowserTab = obj({
	tab: TabId,
	title: str(),
	url: str(),
	origin: str(),
	state: TabState,
	loading: bool(),
	canGoBack: bool(),
	canGoForward: bool(),
	holder: ControlHolder,
	agentGranted: bool(),
	epoch: int(),
	documentRev: int(),
	profile: ProfileKind,
	profileId: str(),
	private: bool(),
	createdBy: CreatedBy,
	taskId: opt(str()),
	error: opt(str()),
	notice: opt(str()),
	dialog: opt(DialogInfo),
	fileChooser: opt(FileChooserInfo),
	review: opt(ReviewInfo),
	grantUntil: opt(int()),
	closeAt: opt(int()),
	remote: opt(
		obj({ mode: oneOf("view", "control"), until: int(), connected: bool() }),
	),
	viewportWidth: int(),
	viewportHeight: int(),
	updatedAt: EpochMs,
});
export type BrowserTab = Static<typeof BrowserTab>;

/** One readable, actionable element on the page. `ref` is valid only for its `documentRev`. */
export const ElementInfo = obj({
	ref: str(),
	tag: str(),
	role: str(),
	name: str(),
	value: opt(str()),
	checked: opt(bool()),
	disabled: bool(),
	rect: Rect,
	href: opt(str()),
});
export type ElementInfo = Static<typeof ElementInfo>;

/** A page's readable text and interactive elements. */
export const PageText = obj({
	tab: TabId,
	url: str(),
	title: str(),
	origin: str(),
	documentRev: int(),
	text: str(),
	truncated: bool(),
	elements: arr(ElementInfo),
});
export type PageText = Static<typeof PageText>;

/** One action the agent may ask the page to perform. */
export const ActInput = union([
	obj({ kind: lit("click"), ref: str() }),
	obj({ kind: lit("fill"), ref: str(), text: str({ max: 64 * 1024 }) }),
	obj({ kind: lit("select"), ref: str(), value: str({ max: 4096 }) }),
	obj({ kind: lit("check"), ref: str(), checked: bool() }),
	obj({ kind: lit("scroll"), dx: int(), dy: int() }),
	obj({ kind: lit("press"), key: str({ max: 64 }) }),
	obj({ kind: lit("wait"), ms: int({ min: 0, max: 5000 }) }),
	obj({ kind: lit("back") }),
	obj({ kind: lit("forward") }),
	obj({ kind: lit("reload") }),
	obj({ kind: lit("navigate"), url: str({ max: 4096 }) }),
]);
export type ActInput = Static<typeof ActInput>;

/** What an agent action came to. `accepted` is not success; `settled` means the page was stable for a moment. */
export const ActResult = obj({
	tab: TabId,
	status: oneOf("accepted", "settled", "unknown", "blocked"),
	documentRev: int(),
	url: str(),
	title: str(),
	message: opt(str()),
	dialog: opt(DialogInfo),
});
export type ActResult = Static<typeof ActResult>;

/** A screenshot as the agent tool receives it. */
export const ScreenshotAnswer = obj({
	tab: TabId,
	type: lit("image"),
	mimeType: lit("image/jpeg"),
	data: str(),
	width: int(),
	height: int(),
});
export type ScreenshotAnswer = Static<typeof ScreenshotAnswer>;

/**
 * A session's browser tabs for a person in the session. Opening, navigating, closing and taking control are checked
 * again on the server; a tab's input socket checks the current epoch.
 */
export const BrowserDoor = browserPlugin.remote("door", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		enter: method(obj({}), obj({ url: str() })),
		view: method(obj({}), obj({ url: str() })),
	},
});

export const LIBRARY_PAGE_SIZE = 40;
export const LibraryKind = oneOf("history", "bookmarks");
export type LibraryKind = Static<typeof LibraryKind>;
export const LibraryPage = obj({
	entries: arr(obj({ url: str(), title: str(), at: int() })),
	more: bool(),
	remember: bool(),
});
export type LibraryPage = Static<typeof LibraryPage>;
export const FindResult = obj({
	index: int(),
	total: int(),
	truncated: bool(),
});
export type FindResult = Static<typeof FindResult>;

export const ManageAction = oneOf(
	"stop",
	"cookies",
	"cache",
	"sites",
	"downloads",
	"history",
	"bookmarks",
	"tasks",
);
export type ManageAction = Static<typeof ManageAction>;
export const BrowserData = obj({
	personal: bool(),
	tabs: int(),
	temporary: int(),
	downloads: int(),
	bytes: int(),
	history: int(),
	bookmarks: int(),
	version: str(),
	exits: int(),
});
export type BrowserData = Static<typeof BrowserData>;
export const ReferenceRequest = obj({
	tab: TabId,
	epoch: int(),
	documentRev: int(),
	width: int(),
	height: int(),
	region: bool(),
});
export type ReferenceRequest = Static<typeof ReferenceRequest>;
export const Reference = obj({
	title: str(),
	origin: str(),
	at: int(),
	width: int(),
	height: int(),
	text: str(),
	truncated: bool(),
	image: opt(str()),
	masks: arr(Rect),
	glyphs: arr(
		obj({
			x: int(),
			y: int(),
			width: int(),
			height: int(),
			ch: str(),
			block: int(),
		}),
	),
});
export type Reference = Static<typeof Reference>;
const EnvironmentId = str({ min: 36, max: 36 });
const Environment = obj({
	id: EnvironmentId,
	label: str(),
	tabs: int(),
	other: bool(),
	running: bool(),
});
export type Environment = Static<typeof Environment>;
export const Browsers = browserPlugin.remote("browsers", {
	version: 6,
	params: { session: SessionId, local: str({ min: 64, max: 64 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { tabs: listOf(BrowserTab), libraryRevision: int() },
	methods: {
		// Owner-only. Never include saved pages, preferences or search strings in BrowserTab or BrowserTools.
		environments: method(obj({}), obj({ items: arr(Environment) })),
		saveEnvironment: method(
			obj({ id: opt(EnvironmentId), label: str({ max: 64 }) }),
			obj({ id: EnvironmentId }),
		),
		stopEnvironment: method(
			obj({ id: EnvironmentId, label: str({ max: 64 }), remove: bool() }),
		),
		chromeLease: method(obj({}), obj({ url: str() })),
		data: method(obj({}), BrowserData),
		manage: method(obj({ action: ManageAction })),
		shareTab: method(
			obj({
				tab: TabId,
				epoch: int(),
				documentRev: int(),
				code: opt(str({ max: 8 })),
				mode: oneOf("view", "control", "off"),
			}),
		),
		library: method(
			obj({
				kind: LibraryKind,
				environment: opt(EnvironmentId),
				query: str({ max: 200 }),
				offset: int({ min: 0 }),
			}),
			LibraryPage,
		),
		remember: method(obj({ on: bool(), environment: opt(EnvironmentId) })),
		clearHistory: method(obj({ environment: opt(EnvironmentId) })),
		forget: method(
			obj({
				kind: LibraryKind,
				environment: opt(EnvironmentId),
				url: str({ max: 2048 }),
			}),
		),
		bookmarked: method(
			obj({ environment: opt(EnvironmentId), url: str({ max: 2048 }) }),
			obj({ saved: bool() }),
		),
		bookmark: method(
			obj({
				tab: TabId,
				url: str({ max: 2048 }),
				documentRev: int(),
				on: bool(),
			}),
		),
		find: method(
			obj({
				tab: TabId,
				epoch: int(),
				documentRev: int(),
				query: str({ max: 256 }),
				index: int(),
			}),
			FindResult,
		),
		/** Open a new personal or named tab; no URL opens an empty new tab. */
		open: method(
			obj({ environment: opt(EnvironmentId), url: opt(str({ max: 4096 })) }),
			obj({ tab: TabId }),
		),
		/** Navigate a tab, taking control for the person first. */
		navigate: method(obj({ tab: TabId, url: str({ max: 4096 }) })),
		back: method(obj({ tab: TabId })),
		forward: method(obj({ tab: TabId })),
		reload: method(obj({ tab: TabId })),
		close: method(obj({ tab: TabId })),
		/** Take control of a tab from the agent, invalidating its old epoch and grant. */
		takeControl: method(
			obj({ tab: TabId }),
			obj({ epoch: int(), holder: ControlHolder, agentGranted: bool() }),
		),
		/** Hand the tab to the session's agent with a fresh epoch. */
		handOff: method(
			obj({
				tab: TabId,
				taskId: ConversationKey,
				epoch: int(),
				documentRev: int(),
			}),
			obj({ epoch: int(), holder: ControlHolder, agentGranted: bool() }),
		),
		/** Turn private mode on (also taking control) or off (without restoring an agent grant). */
		setPrivate: method(
			obj({ tab: TabId, private: bool() }),
			obj({ private: bool() }),
		),
		/** A one-use socket address for this tab's live view and input. */
		attach: method(obj({ tab: TabId }), obj({ url: str() })),
		reference: method(ReferenceRequest, Reference),
		checkReference: method(ReferenceRequest),
		/** The page's readable text and elements for the person's page-text panel. */
		text: method(
			obj({ tab: TabId, maxLength: opt(int({ min: 200, max: 200_000 })) }),
			PageText,
		),
		elements: method(
			obj({ tab: TabId }),
			obj({ elements: arr(ElementInfo), documentRev: int() }),
		),
		respondDialog: method(
			obj({
				tab: TabId,
				request: str(),
				accept: bool(),
				promptText: opt(str({ max: 65536 })),
			}),
		),
		resize: method(
			obj({
				tab: TabId,
				width: int({ min: 320, max: 2560 }),
				height: int({ min: 240, max: 1600 }),
			}),
		),
		chooseFile: method(
			obj({
				tab: TabId,
				request: str(),
				name: str({ max: 255 }),
				mime: str({ max: 255 }),
				data: str({ max: 5600000 }),
			}),
			obj({ ok: bool() }),
		),
		/** Cancel a file chooser the page is waiting on, without handing it a file. */
		cancelFileChooser: method(obj({ tab: TabId, request: str() })),
		decide: method(
			obj({ tab: TabId, request: str({ max: 64 }), approve: bool() }),
		),
		downloadUrl: method(
			obj({ tab: TabId, id: str({ max: 64 }) }),
			obj({ url: str() }),
		),
		cancelDownload: method(obj({ tab: TabId, id: str({ max: 64 }) })),
		removeDownload: method(obj({ tab: TabId, id: str({ max: 64 }) })),
		downloads: method(
			obj({ tab: TabId }),
			obj({ downloads: arr(DownloadInfo) }),
		),
	},
});

/**
 * A session's browser tools for its own worker. Every method takes the calling task's id so the server can check the
 * tab's grant; an agent never sees a tab the person did not open to it.
 */
export const BrowserTools = browserPlugin.remote("browser-tools", {
	version: 3,
	params: { session: SessionId, run: str({ min: 36, max: 36 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(
			obj({ taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }) }),
			obj({ tabs: arr(BrowserTab) }),
		),
		open: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				url: str({ max: 4096 }),
			}),
			BrowserTab,
		),
		read: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				tab: TabId,
				maxLength: opt(int({ min: 200, max: 200_000 })),
			}),
			PageText,
		),
		act: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				tab: TabId,
				action: ActInput,
				documentRev: opt(int({ min: 0 })),
			}),
			ActResult,
		),
		screenshot: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				tab: TabId,
			}),
			ScreenshotAnswer,
		),
		close: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				tab: TabId,
			}),
			obj({ closed: bool() }),
		),
		requestUser: method(
			obj({
				taskId: str({ min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
				tab: opt(TabId),
				reason: str({ max: 2000 }),
			}),
			obj({ ok: bool() }),
		),
	},
});

/** The browser tools' switches, in Settings order: each the last part of its tool's name. */
export const BROWSER_SWITCHES = [
	"open",
	"read",
	"act",
	"screenshot",
	"list",
	"close",
	"request_user",
] as const;

/** The browser tools (`hooty.browser.tools`): one switch per tool, seeded on. */
const browserToolsKind = browserPlugin.thing(
	"tools",
	toolSwitches(BROWSER_SWITCHES, "Browser tools"),
);

/** The browser tools kind, exported with its public shape so the plugin compiles across package boundaries. */
export const BrowserToolsKind: ThingKind<
	Contract,
	{ disabled: string[] },
	unknown
> = browserToolsKind;

/** A URL's origin, or an empty string when it has none (`about:blank`). */
export function originOf(url: string): string {
	try {
		const parsed = new URL(url);
		return parsed.origin === "null" ? "" : parsed.origin;
	} catch {
		return "";
	}
}

/** A tab's id as the wire schema checks it. */
export function isTabId(value: string): value is TabId {
	return (
		value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value)
	);
}

/** A URL's scheme is one a browser tab may open (HTTP or HTTPS). */
export function isHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

/** A page with no URL yet. */
export const BLANK_URL = "about:blank";

/** `about:blank` or an HTTP(S) URL: what the person's address bar may open. */
export function isAddressUrl(value: string): boolean {
	return value === BLANK_URL || isHttpUrl(value);
}

/** A value's JSON shape for diagnostics, never used as data. */
export function jsonDebug(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

// A long-lived reference held by the session worker (not the model) spans individual tool calls.
const BoundRun = obj({
	taskId: ConversationKey,
	run: str({ min: 36, max: 36 }),
});
export const BrowserRuns = browserPlugin.remote("runs", {
	version: 1,
	params: { session: SessionId, worker: str({ min: 36, max: 36 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { begin: method(BoundRun), finish: method(BoundRun) },
});
