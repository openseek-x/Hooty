// The browser host: one Chromium process per profile, one CDP session per tab, one controller per tab.
// The session and permission controller runs in the trusted plugin. Each local engine owns a separate Chromium and its private pipe.

import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	ChordError,
	contribute,
	epochNow,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	reportError,
	untilAborted,
	uuidv7,
	type Writable,
} from "@earendil-works/pi-roam/v1";
import {
	PersonsRemoved,
	ServerRuntime,
	WorkspaceChanges,
} from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type {
	ActInput,
	ActResult,
	BrowserData,
	BrowserTab,
	DialogInfo,
	DownloadInfo,
	ElementInfo,
	FileChooserInfo,
	FindResult,
	ManageAction,
	PageText,
	ProfileKind,
	Rect,
	Reference,
	ReferenceRequest,
	ScreenshotAnswer,
	TabId,
	TabState,
} from "../contract.ts";
import { BLANK_URL, isAddressUrl, isHttpUrl, originOf } from "../contract.ts";
import { messages } from "../messages.ts";
import { browserPlugin } from "../plugin.ts";
import { canSaveAddress } from "../saved-url.ts";
import {
	VIEWPORT_MAX_HEIGHT,
	VIEWPORT_MAX_WIDTH,
	viewportPixels,
	viewportScale,
} from "../viewport.ts";
import { Activity } from "./activity.ts";
import {
	ApprovalNeeded,
	decisionExpression,
	guardExpression,
} from "./approval.ts";
import { isRecord } from "./cdp.ts";
import {
	type ChromiumRuntime,
	findChromium,
	launchChromium,
	stopChromium,
} from "./chromium.ts";
import { ControlArbiter, type ControlState } from "./control.ts";
import { DownloadShelf } from "./downloads.ts";
import { embeddedVersion } from "./embedded.ts";
import {
	eraseEnvironment,
	erasePersonal,
	namedFolder,
} from "./environments.ts";
import { findExpression } from "./find.ts";
import { BrowserLibrary } from "./library.ts";
import { menuExpression, type PageStamp, readPdf } from "./page-actions.ts";
import {
	checkExpression,
	clickExpression,
	ELEMENTS_EXPRESSION,
	fillExpression,
	META_EXPRESSION,
	PERSONAL_PAGE,
	SENSITIVE,
	SENSITIVE_DOCUMENT,
	scrollExpression,
	selectExpression,
	TEXT_EXPRESSION,
} from "./page-script.ts";
import {
	isBlockedForTask,
	normalizeAddress,
	normalizeHttpUrl,
	PRIVATE_BLOCK_PATTERNS,
	personalProfileId,
	profileDirName,
	safeFileName,
	taskProfileId,
} from "./policy.ts";
import { referenceExpression } from "./reference.ts";
import { type SenderOp, senderExpression } from "./rtc-script.ts";
import { GRANT_MS, type Run, Runs } from "./runs.ts";
import { type RemoteDevice, Sharing } from "./sharing.ts";
import { bytesIn, clearTransient, lockProfile, reapTasks } from "./storage.ts";

/** What the browser host publishes to the plugin: itself while live, or that it restarts. */
export type RunningBrowsers =
	| { readonly kind: "live"; readonly host: BrowserHost }
	| { readonly kind: "restarting" };

/** The host's one registry contribution. */
export const RunningBrowsersRegistry = browserPlugin.registry<
	RunningBrowsers,
	RunningBrowsers
>("running", {
	version: 1,
});

/** The host's object: it lives for the plugin's life and is reached through the registry. */
export const BrowserHostObject = browserPlugin.local("host", {
	version: 1,
	params: {},
	members: {},
});

const RESTARTING: RunningBrowsers = { kind: "restarting" };

/** The host while live, else the refusal of a call made while it restarts. */
export function liveHost(running: RunningBrowsers): BrowserHost {
	if (running.kind === "live") return running.host;
	throw new ChordError({
		code: "unavailable",
		message: "browser: the browser restarts; try again",
		details: { message: messages.message("restarting") },
	});
}

/** Serves the host on `host`, the registry with it, and holds it for the plugin's life. */
export function serveHost(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RunningBrowsersRegistry, { compose: theHost });
	host.serve(BrowserHostObject, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const published = self.writable<RunningBrowsers>(RESTARTING);
		const browserHost = new BrowserHost(runtime.value.dataDir, published);
		self.contribute(RunningBrowsersRegistry, published);
		self.contribute(PersonsRemoved, async (persons) => {
			for (const owner of persons) await browserHost.forgetOwner(owner);
		});
		self.contribute(WorkspaceChanges, {
			owner: browserPlugin.name,
			leaving: ({ workspace, kind }) => {
				if (kind === SessionWorkspace.name)
					void browserHost
						.endSession(workspace, false)
						.catch((error) =>
							reportError("browser: ending the previous session", error),
						);
			},
			changed: async ({ change, workspaces }) => {
				if (change !== "removed") return;
				const closing: Promise<void>[] = [];
				for (const { workspace, kind } of workspaces)
					if (kind === SessionWorkspace.name)
						closing.push(browserHost.endSession(workspace, true));
				await Promise.all(closing);
			},
		});
		self.onLive(async (ctx) => {
			browserHost.start();
			await untilAborted(ctx);
		});
		self.open(
			async () => browserHost,
			(opened) => opened.dispose(),
		);
		return {};
	});
	contribute(
		host,
		browserPlugin.id("host-held"),
		(self) => void self.get(BrowserHostObject, {}),
	);
}

function theHost(
	table: readonly {
		readonly value: RunningBrowsers;
		readonly plugin: string;
	}[],
): RunningBrowsers {
	return table[0]?.value ?? RESTARTING;
}

/** One page viewed over a socket. */
export type Viewer = {
	visible?(): boolean;
	sendJson(message: unknown): void;
	sendFrame(frame: Buffer): void;
};

/** An input event from a person's live view. */
export type InputEvent =
	| {
			readonly kind: "mouse";
			readonly type: "move" | "down" | "up";
			readonly x: number;
			readonly y: number;
			readonly button?: "left" | "right" | "middle";
			readonly buttons?: number;
			readonly modifiers?: number;
	  }
	| {
			readonly kind: "wheel";
			readonly x: number;
			readonly y: number;
			readonly deltaX: number;
			readonly deltaY: number;
	  }
	| {
			readonly kind: "key";
			readonly key: string;
			readonly code: string;
			readonly modifiers: number;
	  }
	| { readonly kind: "text"; readonly text: string };

type ProfileRuntime = {
	readonly key: string;
	readonly kind: ProfileKind;
	readonly profileId: string;
	readonly dir: string;
	readonly userDataDir: string;
	readonly downloadsDir: string;
	readonly runtime: ChromiumRuntime;
	readonly unlock: () => void;
	idleSince?: number;
	readonly tabs: Set<TabId>;
	readonly sessions: Map<string, TabId>;
	readonly downloads: DownloadShelf;
	disposed: boolean;
};

type TabRuntime = {
	readonly id: TabId;
	readonly session: string;
	readonly ownerId: string;
	readonly profile: ProfileRuntime;
	readonly targetId: string;
	readonly sessionId: string;
	readonly createdBy: "person" | "agent";
	readonly taskId: string | undefined;
	readonly control: ControlArbiter;
	world?: number;
	pendingVisit?: boolean;
	skipLoad?: boolean;
	findActive?: boolean;
	checkingTitle?: boolean;
	printing?: boolean;
	grantedOrigin?: string;
	grantUntil?: number;
	closeAt?: number;
	creatorRun?: Run;

	privateMode: boolean;
	review?: {
		info: NonNullable<BrowserTab["review"]>;
		taskId: string;
		epoch: number;
		rev: number;
		url: string;
		timer: ReturnType<typeof setTimeout>;
	};
	deciding?: boolean;
	closed: boolean;
	state: TabState;
	title: string;
	url: string;
	origin: string;
	loading: boolean;
	canGoBack: boolean;
	canGoForward: boolean;
	documentRev: number;
	viewport: { width: number; height: number };
	scale: number;
	dialog: DialogInfo | undefined;
	fileChooser: (FileChooserInfo & { backendNodeId: number }) | undefined;
	error: string | undefined;
	notice: string | undefined;
	activity?: Activity;
	readonly viewers: Set<Viewer>;
	screencast: boolean;
	scrolled?: boolean;
	castEpoch?: number;
	frameSeq: number;
	frameTimer?: ReturnType<typeof setTimeout>;
	sizeSent?: number;
	lastFrame: Buffer | undefined;
	abort: AbortController | undefined;
};

type OpenedTab = {
	readonly session: string;
	readonly ownerId: string;
	readonly kind: ProfileKind;
	readonly profileId: string;
	readonly taskId?: string;
	readonly createdBy: "person" | "agent";
	readonly url?: string;
	readonly grantAgent?: boolean;
	readonly creatorRun?: Run;
};

/** The browser host for one plugin server life. */
export class BrowserHost {
	readonly library: BrowserLibrary;
	readonly #dataDir: string;
	readonly #published: Pick<Writable<RunningBrowsers>, "set">;
	readonly #starting = new Map<string, Promise<ProfileRuntime>>();
	readonly #profiles = new Map<string, ProfileRuntime>();
	readonly #tabs = new Map<TabId, TabRuntime>();
	readonly #watchers = new Map<string, Set<() => void>>();
	readonly #profileWatchers = new Set<() => void>();
	#disposed = false;
	readonly sharing = new Sharing(this);
	#nextSweep = Date.now() + 3600_000;
	shareTab(
		session: string,
		owner: string,
		id: TabId,
		epoch: number,
		rev: number,
		mode: "view" | "control" | "off",
		code?: string,
	) {
		const tab = this.#find(session, id);
		if (!this.hasTab(session, id, owner))
			throw forbidden("browser: no such tab");
		if (mode === "off") {
			this.#takeControl(tab);
			return;
		}
		if (
			tab.control.current().epoch !== epoch ||
			rev !== tab.documentRev ||
			tab.loading ||
			!tab.origin ||
			!isHttpUrl(tab.url) ||
			tab.privateMode ||
			tab.dialog ||
			tab.fileChooser ||
			tab.review ||
			tab.deciding ||
			this.sharing.status(tab.id)
		)
			throw forbidden("browser: cannot share this document", {
				message: messages.message("staleDocument"),
			});
		// Both modes displace any AI grant. A fresh frame and epoch are required after pairing.
		this.sharing.pair(
			session,
			owner,
			() => {
				this.#takeControl(tab);
				tab.lastFrame = undefined;
				return this.#rowOf(tab);
			},
			code,
			mode,
		);
		this.#publishTab(tab);
		this.#ensureFrame(tab);
	}
	readonly #runs = new Runs((run) => this.#revoke(run));
	readonly #locked = new Set<string>();
	readonly #closing = new Map<string, Promise<void>>();
	readonly #opening = new Map<string, number>();
	readonly #openingTabs = new Set<{
		session: string;
		owner: string;
		cancelled: boolean;
	}>();
	#otherSession(profile: ProfileRuntime, session: string) {
		return (
			profile.downloads.hasOtherSession(session) ||
			Array.from(profile.tabs).some(
				(id) => this.#tabs.get(id)?.session !== session,
			)
		);
	}
	environments(session: string, owner: string) {
		return this.library.environments(owner).map((env) => {
			const runtime = this.#profiles.get(`named:${env.id}`);
			const other = !!runtime && this.#otherSession(runtime, session);
			return {
				...env,
				running: !!runtime,
				other,
				tabs: Array.from(runtime?.tabs ?? []).filter(
					(id) => this.#tabs.get(id)?.session === session,
				).length,
			};
		});
	}
	saveEnvironment(owner: string, label: string, id?: string) {
		if (id !== undefined && this.#locked.has(`named:${id}`))
			throw forbidden("browser: busy");
		try {
			return this.library.saveEnvironment(owner, label, id);
		} catch {
			throw invalid("args", "browser: invalid environment", {
				message: messages.message("envInvalid"),
			});
		}
	}
	async stopEnvironment(
		session: string,
		owner: string,
		id: string,
		remove: boolean,
		label: string,
	) {
		const key = `named:${id}`;
		if (
			this.library.requireEnvironment(owner, id) !== label ||
			this.#locked.has(key) ||
			this.#opening.has(id) ||
			this.#starting.has(key)
		)
			throw forbidden("browser: busy", {
				message: messages.message("envBusy"),
			});
		const profile = this.#profiles.get(key);
		if (profile && this.#otherSession(profile, session))
			throw forbidden("browser: another session", {
				message: messages.message("envBusy"),
			});
		this.#locked.add(key);
		try {
			if (profile) await this.#disposeProfile(profile, false);
			await this.#closing.get(key);
			if (remove)
				await eraseEnvironment(this.#dataDir, id, () =>
					this.library.dropEnvironment(owner, id),
				);
		} finally {
			this.#locked.delete(key);
		}
	}
	// 仅永久移除人员时调用。先撤销跨会话控制和正在打开的标签，再持锁清理该人的各个环境。
	async forgetOwner(owner: string) {
		for (const opening of this.#openingTabs)
			if (opening.owner === owner) opening.cancelled = true;
		this.sharing.endOwner(owner);
		for (const tab of this.#tabs.values())
			if (tab.ownerId === owner) this.#takeControl(tab);
		const named = this.library.environments(owner);
		const personal = `personal:${personalProfileId(owner)}`;
		const keys = [personal, ...named.map(({ id }) => `named:${id}`)];
		if (keys.some((key) => this.#locked.has(key)))
			throw new Error("browser: profile busy");
		for (const key of keys) this.#locked.add(key);
		try {
			for (const key of keys) {
				await this.#starting.get(key);
				const profile = this.#profiles.get(key);
				if (profile) await this.#disposeProfile(profile, false);
				await this.#closing.get(key);
			}
			for (const { id } of named)
				await eraseEnvironment(this.#dataDir, id, () =>
					this.library.dropEnvironment(owner, id),
				);
			await erasePersonal(this.#dataDir, owner, () =>
				this.library.dropPersonal(owner),
			);
		} finally {
			for (const key of keys) this.#locked.delete(key);
		}
	}
	#scope(tab: TabRuntime) {
		return this.library.scope(
			tab.ownerId,
			tab.profile.kind === "named" ? tab.profile.profileId : undefined,
		);
	}
	#personalFolder(owner: string) {
		return join(
			this.#dataDir,
			"browser",
			"personal",
			profileDirName(personalProfileId(owner)),
		);
	}
	#environments(session: string, owner: string) {
		const profile = this.#profiles.get(`personal:${personalProfileId(owner)}`);
		const tasks = [...this.#profiles.values()].filter(
			(p) =>
				p.kind === "task" &&
				[...p.tabs].some((id) => this.hasTab(session, id, owner)),
		);
		const named = this.library
			.environments(owner)
			.flatMap(({ id }) => this.#profiles.get(`named:${id}`) ?? []);
		const profiles = profile
			? [profile, ...tasks, ...named]
			: [...tasks, ...named];
		return { profile, tasks, profiles };
	}
	/** 管理页只在打开、手动刷新或清理后重新测量目录。 */
	async data(session: string, owner: string): Promise<BrowserData> {
		return this.summary(
			session,
			owner,
			await bytesIn(this.#personalFolder(owner)),
		);
	}
	summary(session: string, owner: string, bytes: number): BrowserData {
		const { profile, tasks, profiles } = this.#environments(session, owner);
		return {
			personal: !!profile,
			tabs: profile?.tabs.size ?? 0,
			temporary: tasks.length,
			downloads: profiles.reduce(
				(n, p) =>
					n + p.downloads.list(session).filter((item) => item.done).length,
				0,
			),
			version: profiles[0]?.runtime.version ?? "",
			exits: this.#exits,
			history: this.library.count(owner, "history"),
			bookmarks: this.library.count(owner, "bookmarks"),
			bytes,
		};
	}
	async manage(session: string, owner: string, action: ManageAction) {
		const {
			profile: personal,
			tasks,
			profiles,
		} = this.#environments(session, owner);
		if (action === "cache" || action === "cookies") {
			const tabs = Array.from(personal?.tabs ?? []).flatMap(
				(id) => this.#tabs.get(id) ?? [],
			);
			const tab = tabs[0];
			if (!tab || tab.closed)
				throw new Error("browser: personal browser is not running");
			if (action === "cookies")
				for (const page of tabs) this.#takeControl(page);
			await this.#send(
				tab,
				action === "cache"
					? "Network.clearBrowserCache"
					: "Network.clearBrowserCookies",
			);
			return;
		}
		if (action === "history" || action === "bookmarks") {
			if (action === "history") this.clearHistory(owner);
			else this.library.clear(owner, action);
			return;
		}
		if (action === "downloads") {
			for (const p of profiles)
				for (const item of p.downloads.list(session))
					if (item.done) await p.downloads.remove(session, item.id);
			return;
		}
		if (action === "tasks") {
			await Promise.all(tasks.map((p) => this.#disposeProfile(p, true)));
			return;
		}
		if (action !== "stop" && action !== "sites")
			throw new Error("browser: invalid action");
		const key = `personal:${personalProfileId(owner)}`;
		if (this.#locked.has(key)) throw new Error("browser: profile busy");
		this.#locked.add(key);
		try {
			await this.#starting.get(key);
			const profile = this.#profiles.get(key);
			if (profile) await this.#disposeProfile(profile, false);
			await this.#closing.get(key);
			if (action === "sites") {
				const folder = this.#personalFolder(owner);
				await mkdir(folder, { recursive: true, mode: 0o700 });
				const unlock = lockProfile(folder);
				try {
					await clearTransient(folder);
					await rm(join(folder, "profile"), {
						recursive: true,
						force: true,
						maxRetries: 3,
					});
				} finally {
					unlock();
				}
			}
		} finally {
			this.#locked.delete(key);
		}
	}

	#exits = 0;
	#timer?: ReturnType<typeof setInterval>;
	beginRun(
		session: string,
		taskId: string,
		worker: string,
		run: string,
		person?: string,
	) {
		this.#runs.begin(session, taskId, worker, run, person);
	}
	finishRun(session: string, taskId: string, worker: string, run: string) {
		this.#runs.finish({ session, taskId, worker, run });
	}
	endWorker(session: string, worker: string) {
		this.#runs.endWorker(session, worker);
	}
	checkRun(session: string, taskId: string, run: string, person?: string) {
		this.#runs.check(session, taskId, run, person);
	}
	// Revoke synchronously, before waiting for Chromium. A profile can contain
	// personal tabs belonging to other sessions; never stop it as a whole here.
	async endSession(session: string, removed: boolean) {
		for (const opening of this.#openingTabs)
			if (opening.session === session) opening.cancelled = true;
		this.sharing.endSession(session);
		const closing: Promise<void>[] = [];
		for (const tab of this.#tabs.values()) {
			if (tab.session !== session) continue;
			this.#takeControl(tab);
			if (removed || tab.profile.kind === "task") {
				closing.push(this.#closeTab(tab));
			} else {
				for (const viewer of tab.viewers) viewer.sendJson({ type: "closed" });
				tab.viewers.clear();
				closing.push(this.#stopScreencast(tab));
			}
		}
		this.#runs.endSession(session);
		if (removed)
			for (const profile of this.#profiles.values())
				if (profile.kind !== "task") profile.downloads.retireSession(session);
		await Promise.all(closing);
	}
	#revoke(run: Run) {
		for (const tab of this.#tabs.values()) {
			if (tab.session !== run.session) continue;
			const granted = tab.control.canAgentUse(run.taskId);
			const owned = tab.creatorRun === run;
			const reviewing = tab.review?.taskId === run.taskId;
			if (granted || reviewing) this.#takeControl(tab);
			if (!owned) continue;
			// A temporary page the person is handling stays visible for a grace period; never silently regrant it.
			if (
				granted &&
				!tab.dialog &&
				!tab.fileChooser &&
				!tab.profile.downloads.list(tab.session).length
			) {
				void this.#closeTab(tab).catch(() => {});
			} else {
				tab.closeAt = Date.now() + GRANT_MS;
				this.#publishTab(tab);
			}
		}
	}
	#expire() {
		const now = Date.now();
		this.#runs.expire(now);
		if (now >= this.#nextSweep) {
			this.#nextSweep = now + 3600_000;
			void reapTasks(this.#dataDir).catch(() => {});
		}
		this.sharing.expire(now);
		for (const profile of this.#profiles.values()) {
			profile.downloads.retryCleanup(now);
			if (profile.tabs.size || profile.downloads.hasItems) {
				profile.idleSince = undefined;
				continue;
			}
			profile.idleSince ??= now;
			if (now - profile.idleSince >= 300_000)
				void this.#disposeProfile(profile, profile.kind === "task").catch(
					() => {},
				);
		}
		for (const tab of this.#tabs.values()) {
			if (tab.grantUntil && tab.grantUntil <= now) this.#takeControl(tab);
			if (tab.closeAt && tab.closeAt <= now)
				void this.#closeTab(tab).catch(() => {});
			else if (!tab.checkingTitle && this.#hasAudience(tab)) {
				// Headless Shell does not emit Target.targetInfoChanged for every title change.
				// Reuse this 1 Hz clock, only while visible, with at most one check in flight.
				tab.checkingTitle = true;
				void this.#refreshTitle(tab)
					.catch(() => {})
					.finally(() => {
						tab.checkingTitle = false;
					});
			}
		}
	}

	constructor(
		dataDir: string,
		published: Pick<Writable<RunningBrowsers>, "set">,
	) {
		this.#dataDir = dataDir;
		this.library = new BrowserLibrary(dataDir);
		this.#published = published;
	}

	/** Publishes the host as live. */
	start(): void {
		if (this.#disposed) return;
		if (!this.#timer) {
			this.#timer = setInterval(() => this.#expire(), 1000);
			this.#timer.unref();
			void reapTasks(this.#dataDir).catch(() => {});
		}
		this.#published.set({ kind: "live", host: this });
	}

	/** Stops every Chromium process and releases the profile directories that are temporary. */
	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		clearInterval(this.#timer);
		this.sharing.dispose();
		this.#profileWatchers.clear();
		this.library.close();
		// Chord may already have detached the writable when the facet goes away.
		try {
			this.#published.set(RESTARTING);
		} catch {
			/* teardown must still stop all children */
		}
		await Promise.allSettled(this.#starting.values());
		await Promise.allSettled(this.#closing.values());
		const profiles = [...this.#profiles.values()];
		this.#profiles.clear();
		for (const profile of profiles)
			await this.#disposeProfile(profile, profile.kind === "task");
		for (const tab of this.#tabs.values()) {
			tab.closed = true;
			this.#dropReview(tab);
			tab.abort?.abort();
			tab.viewers.clear();
		}
		this.#tabs.clear();
		for (const watchers of this.#watchers.values()) {
			for (const changed of watchers) changed();
		}
		this.#watchers.clear();
	}

	/** Whether `tabId` exists in `session` and is still open. */
	hasTab(session: string, tabId: TabId, owner: string): boolean {
		const tab = this.#tabs.get(tabId);
		return (
			tab !== undefined &&
			tab.session === session &&
			!tab.closed &&
			(tab.profile.kind === "task"
				? tab.creatorRun?.person === undefined ||
					tab.creatorRun.person === owner
				: tab.ownerId === owner)
		);
	}

	/** A session's tabs, oldest first, as the page sees them. */
	tabsOf(session: string, owner: string): BrowserTab[] {
		return [...this.#tabs.values()]
			.filter((tab) => this.hasTab(session, tab.id, owner))
			.map((tab) => this.#rowOf(tab))
			.sort((a, b) => (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0));
	}

	/** 命名环境跨会话共用。只在环境、标签或下载集合变化时更新统计，不监听画面和加载进度。 */
	watchData(owner: string, changed: () => void) {
		const stop = this.library.watch(owner, changed);
		this.#profileWatchers.add(changed);
		return () => {
			stop();
			this.#profileWatchers.delete(changed);
		};
	}

	#profilesChanged() {
		for (const changed of this.#profileWatchers) changed();
	}

	/** Calls `changed` when a tab of `session` changes; returns the unsubscribe. */
	watchTabs(session: string, changed: () => void): () => void {
		let watchers = this.#watchers.get(session);
		if (watchers === undefined) {
			watchers = new Set();
			this.#watchers.set(session, watchers);
		}
		const own = watchers;
		own.add(changed);
		return () => {
			own.delete(changed);
			if (own.size === 0) this.#watchers.delete(session);
		};
	}

	#activity(tab: TabRuntime) {
		tab.activity ??= new Activity((message) => {
			for (const viewer of tab.viewers) viewer.sendJson(message);
		});
		return tab.activity;
	}
	/** Subscribes a live viewer to `tabId`; answers the unsubscribe. */
	addViewer(session: string, tabId: TabId, viewer: Viewer): () => void {
		const tab = this.#find(session, tabId);
		tab.viewers.add(viewer);
		if (tab.activity && !tab.privateMode)
			viewer.sendJson(tab.activity.snapshot());
		viewer.sendJson({ type: "state", tab: this.#rowOf(tab) });
		viewer.sendJson({
			type: "downloads",
			downloads: tab.profile.downloads.list(session),
		});
		viewer.sendJson({ type: "control", ...tab.control.current() });
		if (viewer.visible?.() !== false) {
			if (tab.screencast && tab.lastFrame) viewer.sendFrame(tab.lastFrame);
			void this.#startScreencast(tab);
		}
		return () => {
			tab.viewers.delete(viewer);
			if (!tab.viewers.size) this.#clearFind(tab);
			if (!this.#hasAudience(tab)) void this.#stopScreencast(tab);
		};
	}
	#hasAudience(tab: TabRuntime) {
		for (const viewer of tab.viewers)
			if (viewer.visible?.() !== false) return true;
		return false;
	}
	// Only the picture pauses. The tab, permission watch and download events keep their lifetimes.
	audience(session: string, tabId: TabId) {
		const tab = this.#tabs.get(tabId);
		if (!tab || tab.session !== session || tab.closed) return;
		if (!this.#hasAudience(tab)) void this.#stopScreencast(tab);
		else if (!tab.screencast) void this.#startScreencast(tab);
		else {
			tab.lastFrame = undefined;
			this.#ensureFrame(tab);
		}
	}
	async videoOperation(session: string, id: TabId, op: SenderOp) {
		const tab = this.#find(session, id);
		const valid = () =>
			!tab.closed &&
			(tab.profile.kind === "personal" || tab.profile.kind === "named") &&
			!tab.privateMode &&
			!this.sharing.status(id) &&
			tab.control.current().holder === "user" &&
			!tab.dialog &&
			!tab.fileChooser &&
			!tab.loading &&
			isHttpUrl(tab.url) &&
			!tab.review &&
			tab.screencast;
		if (op.kind !== "stop" && !valid()) return;
		if (op.kind === "offer") {
			const pixels = viewportPixels(
				tab.viewport.width,
				tab.viewport.height,
				tab.scale,
			);
			if (op.width !== pixels.width || op.height !== pixels.height) return;
		}
		if (op.kind === "draw") {
			if (tab.world === undefined) return false;
			const { result } = await this.#send<{ result?: { value?: unknown } }>(
				tab,
				"Hooty.drawVideo",
				{ contextId: tab.world, key: op.key, jpeg: op.jpeg },
			);
			return result?.value === true;
		}
		return this.#evalJson(
			tab,
			senderExpression(op),
			op.kind === "stop" ? undefined : valid,
		);
	}
	captureActive(session: string, id: TabId) {
		return this.#find(session, id).screencast;
	}

	/** A person's input, checked against the tab's current epoch. */
	async input(
		session: string,
		tabId: TabId,
		epoch: number,
		event: InputEvent,
		width?: number,
		height?: number,
		device?: RemoteDevice,
	): Promise<void> {
		const tab = this.#find(session, tabId);
		if (device && !this.sharing.controls(tabId, device)) return;
		if (
			width !== undefined &&
			(width !== tab.viewport.width || height !== tab.viewport.height)
		)
			return;
		if (!tab.control.acceptsInput(epoch)) return;
		if (!device && this.sharing.status(tab.id)?.mode === "control") {
			if (event.kind !== "mouse" || event.type !== "move")
				this.#takeControl(tab);
			return;
		}
		if (tab.deciding) return;
		if (
			tab.review &&
			event.kind !== "wheel" &&
			!(event.kind === "mouse" && event.type === "move")
		)
			return;
		if (event.kind === "wheel") tab.scrolled = tab.screencast;
		if (event.kind === "mouse" && event.type === "down" && tab.scrolled) {
			// 连续滚动后 Chromium 会将首次点击的画面推迟约 300 毫秒。
			// 当前页仍在前台。只重启采集，重新设置视口会让按下与松开用不同的倍率。
			void this.#stopScreencast(tab);
			void this.#startScreencast(tab, "afterScroll");
		}
		await this.#dispatchInput(tab, event);
	}

	// Recheck after every await: the page may navigate, change owner or lose its viewer while printing.
	#localPage(
		session: string,
		id: TabId,
		stamp: PageStamp,
		connected: () => boolean,
	) {
		const tab = this.#find(session, id),
			viewport = tab.viewport;
		const valid = () =>
			connected() &&
			!tab.closed &&
			!tab.loading &&
			!tab.review &&
			!tab.dialog &&
			!tab.fileChooser &&
			!tab.deciding &&
			!this.sharing.status(id) &&
			tab.control.acceptsInput(stamp.epoch) &&
			tab.documentRev === stamp.documentRev &&
			tab.viewport === viewport &&
			viewport.width === stamp.width &&
			viewport.height === stamp.height &&
			isHttpUrl(tab.url);
		if (!valid()) throw Error("page unavailable");
		return { tab, valid };
	}
	async pageMenu(
		session: string,
		id: TabId,
		stamp: PageStamp,
		x: number,
		y: number,
		connected: () => boolean,
	) {
		const { tab, valid } = this.#localPage(session, id, stamp, connected);
		if (x < 0 || y < 0 || x >= stamp.width || y >= stamp.height)
			throw Error("invalid pointer");
		const result = await this.#evalJson<{ link?: string; text?: string }>(
			tab,
			menuExpression(x, y),
			valid,
		);
		if (!valid() || !result) throw Error("page unavailable");
		return {
			link:
				tab.profile.kind !== "task" && result.link
					? normalizeHttpUrl(result.link)
					: undefined,
			text: result.text,
		};
	}
	async pagePdf(
		session: string,
		id: TabId,
		stamp: PageStamp,
		connected: () => boolean,
	) {
		const { tab, valid } = this.#localPage(session, id, stamp, connected);
		if (tab.printing) throw Error("already printing");
		tab.printing = true;
		try {
			const { stream } = await this.#send<{ stream: string }>(
				tab,
				"Page.printToPDF",
				{
					transferMode: "ReturnAsStream",
					printBackground: true,
					preferCSSPageSize: true,
				},
			);
			if (!stream) throw Error("no PDF");
			try {
				return await readPdf(
					() => this.#send(tab, "IO.read", { handle: stream, size: 262144 }),
					valid,
				);
			} finally {
				void this.#send(tab, "IO.close", { handle: stream }).catch(() => {});
			}
		} finally {
			tab.printing = false;
		}
	}

	/** The person takes control: a new epoch, and the agent's grant ends. */
	takeControl(session: string, tabId: TabId): ControlState {
		return this.#takeControl(this.#find(session, tabId));
	}

	/** The person hands the tab to the session's agent. */
	handOff(
		session: string,
		tabId: TabId,
		taskId: string,
		epoch: number,
		documentRev: number,
	): ControlState {
		const tab = this.#find(session, tabId);
		if (tab.privateMode)
			throw forbidden("browser: private mode", {
				message: messages.message("privateBlocked"),
			});
		if (
			documentRev !== tab.documentRev ||
			this.sharing.status(tab.id) ||
			!tab.origin ||
			tab.review ||
			tab.deciding ||
			tab.loading ||
			tab.fileChooser ||
			tab.dialog
		)
			throw invalid("args", "browser: changed document", {
				message: messages.message("staleDocument"),
			});
		const state = tab.control.handOff(taskId, epoch);
		if (!state)
			throw forbidden("browser: invalid grant", {
				message: messages.message("notYourTask"),
			});
		this.#activity(tab).reset();
		this.#activity(tab).begin("grant", "done");
		tab.pendingVisit = false;
		tab.grantUntil = Date.now() + GRANT_MS;
		this.#clearFind(tab);
		tab.grantedOrigin = tab.profile.kind !== "task" ? tab.origin : undefined;
		tab.notice = undefined;
		this.#publishTab(tab);
		return state;
	}

	/** Private mode stops agent reads, screenshots and actions; turning it off does not restore the grant. */
	setPrivate(
		session: string,
		tabId: TabId,
		privateMode: boolean,
	): { readonly private: boolean } {
		const tab = this.#find(session, tabId);
		if (privateMode) {
			tab.pendingVisit = false;
			if (tab.loading) tab.skipLoad = true;
			this.#takeControl(tab);
		}
		if (privateMode) tab.activity?.reset();
		tab.privateMode = privateMode;
		this.#publishTab(tab);
		return { private: tab.privateMode };
	}

	/** User tabs may use a named environment. Agents have a separate, task-only entry point. */
	async userOpen(
		session: string,
		ownerId: string,
		url?: string,
		environment?: string,
	): Promise<BrowserTab> {
		let target: string | undefined;
		if (url !== undefined && url.trim() !== "") {
			target = normalizeAddress(url);
			if (target === undefined || !isAddressUrl(target))
				throw invalid("args", "browser: bad address", {
					message: messages.message("badUrl"),
				});
		}
		if (environment !== undefined) {
			this.library.requireEnvironment(ownerId, environment);
			this.#opening.set(environment, (this.#opening.get(environment) ?? 0) + 1);
		}
		try {
			const tab = await this.#openTab({
				session,
				ownerId,
				kind: environment === undefined ? "personal" : "named",
				profileId: environment ?? personalProfileId(ownerId),
				createdBy: "person",
				url: target,
				grantAgent: false,
			});
			return this.#rowOf(tab);
		} finally {
			if (environment !== undefined) {
				const n = (this.#opening.get(environment) ?? 1) - 1;
				if (n) this.#opening.set(environment, n);
				else this.#opening.delete(environment);
			}
		}
	}

	/** Navigates a person's tab, taking control first. */
	async userNavigate(
		session: string,
		tabId: TabId,
		url: string,
	): Promise<void> {
		const tab = this.#find(session, tabId);
		const target = normalizeAddress(url);
		if (target === undefined || !isAddressUrl(target))
			throw invalid("args", "browser: bad URL", {
				message: messages.message("badUrl"),
			});
		this.#takeControl(tab);
		await this.#navigate(tab, target);
	}

	async userBack(session: string, tabId: TabId): Promise<void> {
		const tab = this.#find(session, tabId);
		this.#takeControl(tab);
		await this.#historyMove(tab, -1);
	}

	async userForward(session: string, tabId: TabId): Promise<void> {
		const tab = this.#find(session, tabId);
		this.#takeControl(tab);
		await this.#historyMove(tab, 1);
	}

	async userReload(session: string, tabId: TabId): Promise<void> {
		const tab = this.#find(session, tabId);
		this.#takeControl(tab);
		await this.#reload(tab);
	}

	async userClose(session: string, tabId: TabId): Promise<void> {
		await this.#closeTab(this.#find(session, tabId));
	}

	remember(owner: string, on: boolean) {
		if (!on) this.#cancelVisits(owner);
		this.library.setRemember(owner, on);
	}
	clearHistory(owner: string) {
		this.#cancelVisits(owner);
		this.library.clearHistory(owner);
	}
	#cancelVisits(owner: string) {
		for (const tab of this.#tabs.values())
			if (this.#scope(tab) === owner) tab.pendingVisit = false;
	}
	bookmark(
		session: string,
		id: TabId,
		url: string,
		documentRev: number,
		on: boolean,
	) {
		const tab = this.#find(session, id);
		if (
			tab.url !== url ||
			documentRev !== tab.documentRev ||
			tab.privateMode ||
			(tab.profile.kind !== "personal" && tab.profile.kind !== "named") ||
			tab.loading ||
			tab.error ||
			!canSaveAddress(url)
		)
			throw invalid("args", "browser: not a bookmarkable page", {
				message: messages.message("notSaveable"),
			});
		if (on) this.library.save(this.#scope(tab), "bookmarks", url, tab.title);
		else this.library.remove(this.#scope(tab), "bookmarks", url);
	}

	async userFind(
		session: string,
		id: TabId,
		epoch: number,
		rev: number,
		query: string,
		index: number,
	): Promise<FindResult> {
		const tab = this.#find(session, id);
		const valid = () =>
			!tab.closed && tab.documentRev === rev && tab.control.acceptsInput(epoch);
		if (!valid())
			throw invalid("args", "browser: page or controller changed", {
				message: messages.message("staleDocument"),
			});
		tab.findActive = !!query;
		const result = await this.#evalJson<FindResult>(
			tab,
			findExpression(query, index),
			valid,
		);
		if (!result || !valid())
			throw invalid("args", "browser: cannot find", {
				message: messages.message("findUnavailable"),
			});
		return result;
	}
	#clearFind(tab: TabRuntime) {
		if (!tab.findActive) return;
		tab.findActive = false;
		if (tab.world !== undefined)
			void this.#evalJson(tab, findExpression("", 0)).catch(() => {});
	}

	checkReference(session: string, request: ReferenceRequest) {
		this.#validatedPage(session, request);
	}
	#validatedPage(session: string, request: ReferenceRequest) {
		const { epoch, documentRev, width, height } = request;
		const tab = this.#find(session, request.tab);
		const viewport = tab.viewport,
			url = tab.url;
		const valid = () =>
			!tab.closed &&
			tab.control.acceptsInput(epoch) &&
			tab.documentRev === documentRev &&
			tab.viewport === viewport &&
			width === viewport.width &&
			height === viewport.height &&
			!tab.loading &&
			!tab.review &&
			!tab.dialog &&
			!tab.fileChooser &&
			!tab.privateMode &&
			!this.sharing.status(tab.id) &&
			tab.url === url &&
			canSaveAddress(url);
		const refused = () =>
			forbidden("browser: reference not available", {
				message: messages.message("referenceDenied"),
			});
		if (!valid()) throw refused();
		return { tab, valid, refused, url };
	}
	async reference(
		session: string,
		request: ReferenceRequest,
	): Promise<Reference> {
		const { region, width, height } = request;
		const { tab, valid, refused, url } = this.#validatedPage(session, request);
		type Layout = Pick<Reference, "glyphs" | "masks" | "text" | "truncated"> & {
			scrollX: number;
			scrollY: number;
		};
		const read = () =>
			this.#evalJson<Layout>(tab, referenceExpression(region), valid);
		const layout = await read();
		if (!valid() || !layout) throw refused();
		let image: string | undefined;
		if (region) {
			const result = await this.#screenshot(tab, 86);
			if (
				!valid() ||
				!result.data ||
				result.data.length > 4 * 1024 * 1024 ||
				!fitsViewport(
					Buffer.from(result.data, "base64"),
					viewportPixels(tab.viewport.width, tab.viewport.height, tab.scale),
				)
			)
				throw refused();
			const after = await read();
			if (!valid() || JSON.stringify(layout) !== JSON.stringify(after))
				throw refused();
			image = result.data;
		}
		const title = tab.title
			.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
			.replace(/https?:\/\/\S+/giu, "")
			.trim()
			.slice(0, 120);
		return {
			title,
			origin: new URL(url).origin,
			at: Date.now(),
			width,
			height,
			text: layout.text,
			glyphs: layout.glyphs,
			masks: layout.masks,
			truncated: layout.truncated,
			...(image ? { image } : {}),
		};
	}
	async userText(
		session: string,
		tabId: TabId,
		maxLength?: number,
	): Promise<PageText> {
		return this.#readPage(this.#find(session, tabId), maxLength);
	}

	async userElements(
		session: string,
		tabId: TabId,
	): Promise<{
		readonly elements: ElementInfo[];
		readonly documentRev: number;
	}> {
		const tab = this.#find(session, tabId);
		return {
			elements: await this.#readElements(tab),
			documentRev: tab.documentRev,
		};
	}

	async respondDialog(
		session: string,
		tabId: TabId,
		request: string,
		accept: boolean,
		promptText?: string,
	): Promise<void> {
		const tab = this.#find(session, tabId);
		if (tab.dialog?.request !== request)
			throw invalid("args", "browser: no dialog is open", {
				message: messages.message("noDialog"),
			});
		this.#takeControl(tab);
		await this.#send(tab, "Page.handleJavaScriptDialog", {
			accept,
			...(promptText === undefined ? {} : { promptText }),
		});
		if (tab.dialog?.request === request) tab.dialog = undefined;
		this.#publishTab(tab);
	}

	async setViewport(
		session: string,
		tabId: TabId,
		width: number,
		height: number,
		epoch?: number,
		ratio?: number,
	): Promise<void> {
		const tab = this.#find(session, tabId);
		// Only the person controlling the tab changes the real page's viewport; viewers keep their own window size.
		if (!tab.control.acceptsInput(epoch ?? tab.control.current().epoch)) return;
		const next = {
			width: Math.max(160, Math.min(VIEWPORT_MAX_WIDTH, Math.round(width))),
			height: Math.max(120, Math.min(VIEWPORT_MAX_HEIGHT, Math.round(height))),
		};
		const nextScale = viewportScale(
			ratio === undefined ? tab.scale : ratio,
			next.width,
			next.height,
		);
		if (
			next.width === tab.viewport.width &&
			next.height === tab.viewport.height &&
			nextScale === tab.scale
		)
			return;
		tab.viewport = next;
		tab.scale = nextScale;
		tab.lastFrame = undefined;
		await this.#applyViewport(tab);
		if (tab.viewport !== next || tab.closed) return;
		this.#publishTab(tab);
		this.#ensureFrame(tab);
	}

	async chooseFile(
		session: string,
		tabId: TabId,
		request: string,
		name: string,
		_mime: string,
		data: string,
	): Promise<{ readonly ok: boolean }> {
		const tab = this.#find(session, tabId);
		const chooser = tab.fileChooser;
		if (!chooser || chooser.request !== request)
			throw invalid("args", "browser: no file chooser is open", {
				message: messages.message("noFileChooser"),
			});
		this.#takeControl(tab);
		if (Buffer.byteLength(data, "base64") > 4 * 1024 * 1024)
			throw invalid("args", "browser: too large", {
				message: messages.message("tooLarge"),
			});
		const folder = join(tab.profile.dir, "uploads", tab.id, randomUUID());
		await mkdir(folder, { recursive: true, mode: 0o700 });
		const path = join(folder, safeFileName(name));
		await writeFile(path, Buffer.from(data, "base64"), {
			mode: 0o600,
			flag: "wx",
		});
		if (tab.fileChooser !== chooser || tab.closed) {
			await rm(folder, { recursive: true, force: true });
			throw invalid("args", "browser: file request changed");
		}
		await this.#send(tab, "DOM.setFileInputFiles", {
			files: [path],
			backendNodeId: chooser.backendNodeId,
		});
		if (tab.fileChooser === chooser) tab.fileChooser = undefined;
		this.#publishTab(tab);
		return { ok: true };
	}

	async cancelFileChooser(
		session: string,
		tabId: TabId,
		request: string,
	): Promise<void> {
		const tab = this.#find(session, tabId);
		const chooser = tab.fileChooser;
		if (!chooser || chooser.request !== request)
			throw invalid("args", "browser: no file chooser is open", {
				message: messages.message("noFileChooser"),
			});
		this.#takeControl(tab);
		await this.#send(tab, "DOM.setFileInputFiles", {
			files: [],
			backendNodeId: chooser.backendNodeId,
		});
		if (tab.fileChooser === chooser) tab.fileChooser = undefined;
		this.#publishTab(tab);
	}

	async downloads(session: string, tabId: TabId): Promise<DownloadInfo[]> {
		return this.#find(session, tabId).profile.downloads.list(session);
	}
	cancelDownload(session: string, tabId: TabId, id: string) {
		return this.#find(session, tabId).profile.downloads.cancel(session, id);
	}
	removeDownload(session: string, tabId: TabId, id: string) {
		return this.#find(session, tabId).profile.downloads.remove(session, id);
	}
	downloadReader(session: string, tabId: TabId, id: string) {
		return this.#find(session, tabId).profile.downloads.reader(session, id);
	}

	/** The tabs an agent task may see; a private tab is never listed, not even by title or address. */
	agentList(session: string, taskId: string): BrowserTab[] {
		return [...this.#tabs.values()]
			.filter(
				(tab) =>
					tab.session === session &&
					!tab.closed &&
					!tab.privateMode &&
					(!tab.grantUntil || Date.now() < tab.grantUntil) &&
					tab.control.canAgentUse(taskId),
			)
			.map((tab) => {
				const row = this.#rowOf(tab);
				return this.#agentHistory(tab)
					? row
					: { ...row, canGoBack: false, canGoForward: false };
			});
	}

	/** Opens a tab in the task's temporary profile and grants it to the task. */
	async agentOpen(
		session: string,
		taskId: string,
		url: string,
	): Promise<BrowserTab> {
		const target = normalizeHttpUrl(url);
		if (target === undefined)
			throw invalid("args", "browser: bad URL", {
				message: messages.message("badUrl"),
			});
		if (isBlockedForTask(target))
			throw invalid("args", "browser: private destination blocked", {
				message: messages.message("blockedUrl"),
			});
		const tab = await this.#openTab({
			session,
			ownerId: `task:${taskId}`,
			kind: "task",
			profileId: taskProfileId(
				`${session}:${taskId}:${this.#runs.current(session, taskId)?.profile ?? "standalone"}`,
			),
			creatorRun: this.#runs.current(session, taskId),
			taskId,
			createdBy: "agent",
			url: target,
			grantAgent: true,
		});
		this.#requireAgentTab(tab, taskId);
		this.#activity(tab).begin("open", "done");
		return this.#rowOf(tab);
	}

	/** Reads a page for an agent task. */
	async agentRead(
		session: string,
		taskId: string,
		tabId: TabId,
		maxLength?: number,
	): Promise<PageText> {
		const tab = this.#find(session, tabId);
		this.#requireAgentTab(tab, taskId);
		const { epoch } = tab.control.current();
		const activity = this.#activity(tab),
			step = activity.begin("read");
		try {
			const result = await this.#readPage(tab, maxLength);
			this.#requireEpoch(tab, taskId, epoch);
			activity.finish(step, "done");
			return result;
		} catch (error) {
			activity.finish(step, "failed");
			throw error;
		}
	}

	/** Performs one action for an agent task, with the current epoch checked before and after. */
	async agentAct(
		session: string,
		taskId: string,
		tabId: TabId,
		action: ActInput,
		documentRev?: number,
	): Promise<ActResult> {
		const tab = this.#find(session, tabId);
		this.#requireAgentTab(tab, taskId);
		if (tab.abort)
			throw forbidden("browser: action busy", {
				message: messages.message("busy"),
			});
		if (
			(documentRev !== undefined || "ref" in action) &&
			documentRev !== tab.documentRev
		) {
			throw invalid("args", "browser: stale document", {
				message: messages.message("staleDocument"),
			});
		}
		if (tab.dialog !== undefined) {
			this.#activity(tab).begin(action.kind, "blocked");
			return {
				tab: tab.id,
				status: "blocked",
				documentRev: tab.documentRev,
				url: tab.url,
				title: tab.title,
				message: messages("dialogBlocked"),
				dialog: tab.dialog,
			};
		}
		if (tab.fileChooser !== undefined) {
			this.#activity(tab).begin(action.kind, "blocked");
			return {
				tab: tab.id,
				status: "blocked",
				documentRev: tab.documentRev,
				url: tab.url,
				title: tab.title,
				message: messages("fileTitle"),
			};
		}
		const epoch = tab.control.current().epoch;
		const abort = new AbortController();
		tab.abort = abort;
		const activity = this.#activity(tab),
			step = activity.begin(action.kind);
		let status: ActResult["status"] = "settled";
		try {
			const perform = async (): Promise<ActResult["status"]> => {
				await this.#performAct(tab, action, abort.signal, step);
				const result = await this.#settle(tab, abort.signal);
				// The action itself can reflow the page. A stale aim is worse than no pointer at all.
				if (
					result === "settled" &&
					"ref" in action &&
					!abort.signal.aborted &&
					documentRev === tab.documentRev
				) {
					const rect = await this.#targetRect(tab, action.ref);
					if (!abort.signal.aborted && documentRev === tab.documentRev)
						activity.point(step, rect, epoch, documentRev, tab.viewport);
				}
				return result;
			};
			// A page can hold a CDP dispatch open until its modal has been answered. Never wait on the modal itself.
			const blocked = new Promise<ActResult["status"]>((resolve) => {
				abort.signal.addEventListener(
					"abort",
					() => resolve(tab.dialog || tab.fileChooser ? "blocked" : "unknown"),
					{ once: true },
				);
			});
			status = await Promise.race([perform(), blocked]);
		} catch (error) {
			if (
				error instanceof ApprovalNeeded &&
				!abort.signal.aborted &&
				tab.control.current().epoch === epoch &&
				!tab.closed
			) {
				activity.finish(step, "blocked");
				this.#takeControl(tab);
				const info = error.review;
				const timer = setTimeout(
					() => {
						if (tab.review?.info !== info) return;
						this.#dropReview(tab);
						this.#publishTab(tab);
					},
					Math.max(0, info.expires - Date.now()),
				);
				timer.unref();
				tab.review = {
					taskId,
					info,
					epoch: tab.control.current().epoch,
					rev: tab.documentRev,
					url: tab.url,
					timer,
				};
				this.#publishTab(tab);
				return {
					tab: tab.id,
					status: "blocked",
					documentRev: tab.documentRev,
					url: "",
					title: "",
					message: messages("approvalPending"),
				};
			}
			if (abort.signal.aborted) status = "unknown";
			else {
				activity.finish(step, "failed");
				throw error;
			}
		} finally {
			if (tab.abort === abort) tab.abort = undefined;
		}
		const now = tab.control.current();
		const lost = now.epoch !== epoch || now.holder !== "agent" || tab.closed;
		activity.finish(step, lost ? "unknown" : status);
		if (lost) {
			return {
				tab: tab.id,
				status: "unknown",
				documentRev: tab.documentRev,
				url: "",
				title: "",
				message: messages("controlLost"),
			};
		}
		return {
			tab: tab.id,
			status,
			documentRev: tab.documentRev,
			url: tab.url,
			title: tab.title,
			...(status === "unknown" ? { message: messages("controlLost") } : {}),
			...(tab.dialog === undefined ? {} : { dialog: tab.dialog }),
		};
	}

	/** Takes a JPEG screenshot for an agent task. */
	async agentScreenshot(
		session: string,
		taskId: string,
		tabId: TabId,
	): Promise<ScreenshotAnswer> {
		const tab = this.#find(session, tabId);
		this.#requireAgentTab(tab, taskId);
		const { epoch } = tab.control.current();
		const activity = this.#activity(tab),
			step = activity.begin("screenshot");
		try {
			const revision = tab.documentRev;
			if (tab.dialog !== undefined) {
				throw invalid("args", "browser: the page is waiting for a dialog", {
					message: messages.message("dialogBlocked"),
				});
			}
			if ((await this.#evalJson<boolean>(tab, SENSITIVE_DOCUMENT)) !== false)
				throw forbidden("browser: sensitive content", {
					message: messages.message("sensitive"),
				});
			this.#requireEpoch(tab, taskId, epoch);
			const result = await this.#screenshot(tab, 70);
			this.#requireEpoch(tab, taskId, epoch);
			if (revision !== tab.documentRev || typeof result.data !== "string")
				throw invalid("args", "browser: screenshot failed");
			activity.finish(step, "done");
			return {
				tab: tab.id,
				type: "image",
				mimeType: "image/jpeg",
				data: result.data,
				width: tab.viewport.width * tab.scale,
				height: tab.viewport.height * tab.scale,
			};
		} catch (error) {
			activity.finish(step, "failed");
			throw error;
		}
	}

	/** Closes a tab an agent task opened. */
	async agentClose(
		session: string,
		taskId: string,
		tabId: TabId,
	): Promise<boolean> {
		const tab = this.#find(session, tabId);
		this.#requireAgentTab(tab, taskId);
		if (tab.taskId !== taskId)
			throw forbidden("browser: not this task's tab", {
				message: messages.message("notYourTask"),
			});
		await this.#closeTab(tab);
		return true;
	}

	/** Pauses the task and asks the person to step in. */
	requestUser(
		session: string,
		taskId: string,
		tabId: TabId | undefined,
		reason: string,
	): boolean {
		if (tabId === undefined)
			throw invalid("args", "browser: request_user needs a tab");
		const tab = this.#find(session, tabId);
		this.#requireAgentTab(tab, taskId);
		this.#takeControl(tab);
		tab.notice = reason;
		this.#publishTab(tab);
		return true;
	}

	// ------------------------------------------------------------------------------------------------------------
	// Profiles and tabs
	// ------------------------------------------------------------------------------------------------------------

	async #ensureProfile(
		kind: ProfileKind,
		profileId: string,
	): Promise<ProfileRuntime> {
		if (kind === "connected-chrome")
			throw invalid(
				"args",
				"browser: an externally shared Chrome tab cannot be launched as a local profile",
				{
					message: messages.message("noBrowser"),
				},
			);
		const key = `${kind}:${profileId}`;
		if (this.#locked.has(key))
			throw new Error("browser: profile being cleared");
		const closing = this.#closing.get(key);
		if (closing) {
			await closing;
			return this.#ensureProfile(kind, profileId);
		}
		const pending = this.#starting.get(key);
		if (pending) return pending;
		const existing = this.#profiles.get(key);
		if (existing && !existing.disposed) return existing;
		const creating = this.#createProfile(kind, profileId, key);
		this.#starting.set(key, creating);
		try {
			return await creating;
		} finally {
			this.#starting.delete(key);
		}
	}

	async #createProfile(
		kind: ProfileKind,
		profileId: string,
		key: string,
	): Promise<ProfileRuntime> {
		const executable = findChromium();
		if (executable === undefined)
			throw invalid("args", "browser: Chromium not found", {
				message: messages.message(embeddedVersion ? "badEngine" : "noChromium"),
			});
		const base = join(this.#dataDir, "browser");
		const folder =
			kind === "task"
				? join(base, "tasks", randomUUID())
				: kind === "personal"
					? join(base, "personal", profileDirName(profileId))
					: await namedFolder(this.#dataDir, profileId);
		const userDataDir = join(folder, "profile");
		const downloadsDir = join(folder, "quarantine", randomUUID());
		await mkdir(folder, { recursive: true, mode: 0o700 });
		const unlock = lockProfile(folder);
		let runtime: ChromiumRuntime;
		try {
			await clearTransient(folder);
			runtime = await launchChromium({
				executable,
				userDataDir,
				downloadsDir,
				task: kind === "task",
			});
		} catch (error) {
			unlock();
			if (kind === "task")
				await rm(folder, { recursive: true, force: true }).catch(() => {});
			if (embeddedVersion)
				throw invalid("args", "browser: built-in engine unavailable", {
					message: messages.message("badEngine"),
				});
			throw error;
		}
		const profile: ProfileRuntime = {
			key,
			kind,
			profileId,
			dir: folder,
			userDataDir,
			downloadsDir,
			unlock,
			runtime,
			tabs: new Set(),
			sessions: new Map(),
			downloads: new DownloadShelf(
				downloadsDir,
				(guid) => runtime.cdp.send<void>("Browser.cancelDownload", { guid }),
				(session, change) => {
					if (change === "contents") this.#profilesChanged();
					const downloads = profile.downloads.list(session);
					for (const id of profile.tabs) {
						const tab = this.#tabs.get(id);
						if (tab?.session === session)
							for (const viewer of tab.viewers)
								viewer.sendJson({ type: "downloads", downloads });
					}
				},
			),
			disposed: false,
		};
		this.#profiles.set(key, profile);
		this.#profilesChanged();
		runtime.process.once("exit", () => {
			if (!profile.disposed) this.#exits++;
			void this.#disposeProfile(profile, kind === "task").catch(() => {});
		});
		profile.runtime.cdp.onEvent((event) =>
			this.#onProfileEvent(profile, event),
		);

		return profile;
	}

	async #openTab(options: OpenedTab): Promise<TabRuntime> {
		const opening = {
			session: options.session,
			owner: options.ownerId,
			cancelled: false,
		};
		this.#openingTabs.add(opening);
		try {
			return await this.#startTab(options, opening);
		} finally {
			this.#openingTabs.delete(opening);
		}
	}

	async #startTab(
		options: OpenedTab,
		opening: { cancelled: boolean },
	): Promise<TabRuntime> {
		if (this.#disposed)
			throw invalid("args", "browser: host is stopping", {
				message: messages.message("restarting"),
			});
		const profile = await this.#ensureProfile(options.kind, options.profileId);
		if (opening.cancelled && profile.kind === "task" && !profile.tabs.size)
			await this.#disposeProfile(profile, true);
		if (this.#disposed || profile.disposed || opening.cancelled)
			throw new Error("browser: stopping");
		profile.idleSince = undefined;
		const initial =
			options.url !== undefined && isHttpUrl(options.url)
				? options.url
				: BLANK_URL;
		const created = await profile.runtime.cdp.send<{ targetId: string }>(
			"Target.createTarget",
			{ url: BLANK_URL },
		);
		const attached = await profile.runtime.cdp.send<{ sessionId: string }>(
			"Target.attachToTarget",
			{
				targetId: created.targetId,
				flatten: true,
			},
		);
		const id = String(uuidv7()) as TabId;
		const tab: TabRuntime = {
			id,
			session: options.session,
			ownerId: options.ownerId,
			profile,
			targetId: created.targetId,
			sessionId: attached.sessionId,
			createdBy: options.createdBy,
			taskId: options.taskId,
			control: new ControlArbiter(options.taskId, options.grantAgent),
			creatorRun: options.creatorRun,
			grantUntil: options.grantAgent ? Date.now() + GRANT_MS : undefined,
			privateMode: false,
			closed: false,
			state: "starting",
			title: "",
			url: initial,
			origin: originOf(initial),
			loading: initial !== BLANK_URL,
			canGoBack: false,
			canGoForward: false,
			documentRev: 0,
			viewport: { width: 1280, height: 800 },
			scale: 1,
			dialog: undefined,
			fileChooser: undefined,
			error: undefined,
			notice: undefined,
			viewers: new Set(),
			screencast: false,
			frameSeq: 0,
			lastFrame: undefined,
			abort: undefined,
		};
		this.#tabs.set(id, tab);
		profile.tabs.add(id);
		this.#profilesChanged();
		profile.sessions.set(attached.sessionId, id);
		try {
			if (
				profile.disposed ||
				this.#disposed ||
				opening.cancelled ||
				(options.creatorRun &&
					this.#runs.current(options.session, options.creatorRun.taskId) !==
						options.creatorRun)
			)
				throw new Error("browser: ended during startup");
			await this.#initializeTab(tab, initial);
			if (opening.cancelled || tab.closed)
				throw new Error("browser: ended during startup");
			this.#publishTab(tab);
			return tab;
		} catch (error) {
			await this.#closeTab(tab);
			throw error;
		}
	}

	async #initializeTab(tab: TabRuntime, initial = BLANK_URL): Promise<void> {
		await this.#send(tab, "Page.enable");
		await this.#send(tab, "Runtime.enable");
		await this.#send(tab, "Network.enable");

		await this.#send(tab, "Page.setLifecycleEventsEnabled", { enabled: true });
		await this.#applyViewport(tab);
		await this.#send(tab, "Page.setInterceptFileChooserDialog", {
			enabled: true,
		});

		if (tab.profile.kind === "task") {
			await this.#send(tab, "Network.setBlockedURLs", {
				urls: [...PRIVATE_BLOCK_PATTERNS],
			});
		}
		if (initial !== BLANK_URL) await this.#navigate(tab, initial);
		await this.#waitForDocument(tab, 10_000);
		await this.#refreshMeta(tab).catch(() => undefined);
		tab.state = "ready";
		tab.loading = false;
	}

	async #waitForDocument(tab: TabRuntime, timeoutMs: number): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			if (tab.closed || tab.dialog || tab.fileChooser) return;
			try {
				const state = await this.#evalJson<string>(
					tab,
					"JSON.stringify(document.readyState)",
				);
				if (state === "complete") return;
			} catch {
				// the context may not exist for a moment
			}
			await sleep(100);
		}
	}

	// Single-page apps can replace document.title without navigating. Do not touch origin, history or grants.
	async #refreshTitle(tab: TabRuntime) {
		const revision = tab.documentRev,
			epoch = tab.control.current().epoch;
		const live = () =>
			!tab.closed &&
			!tab.privateMode &&
			!tab.fileChooser &&
			!tab.review &&
			tab.control.acceptsInput(epoch) &&
			!this.sharing.status(tab.id) &&
			this.#hasAudience(tab) &&
			!tab.loading &&
			!tab.dialog &&
			!tab.error &&
			tab.documentRev === revision &&
			isAddressUrl(tab.url);
		if (!live()) return;
		const title = await this.#evalJson<string>(
			tab,
			"JSON.stringify(document.title.slice(0,512))",
			live,
		);
		if (typeof title === "string" && live() && title !== tab.title) {
			tab.title = title;
			this.#publishTab(tab);
		}
	}

	async #refreshMeta(tab: TabRuntime): Promise<void> {
		const revision = tab.documentRev;
		const visitUrl = tab.url;
		const meta = await this.#evalJson<{
			title?: string;
			url?: string;
			origin?: string;
		}>(tab, tab.profile.kind === "task" ? META_EXPRESSION : PERSONAL_PAGE);
		if (revision !== tab.documentRev || tab.closed || visitUrl !== tab.url)
			return;
		if (meta !== undefined && isAddressUrl(meta.url ?? "")) {
			tab.title = meta.title?.slice(0, 512) ?? tab.title;
			tab.url = meta.url ?? tab.url;
			tab.origin = meta.origin ?? originOf(tab.url);
			if (tab.grantedOrigin !== undefined && tab.grantedOrigin !== tab.origin)
				this.#takeControl(tab);
			// Only a new navigation creates a pending visit. A later read/refresh cannot resurrect a cleared row.
			if (tab.pendingVisit && !tab.loading) {
				tab.pendingVisit = false;
				if (
					!tab.error &&
					!tab.privateMode &&
					(tab.profile.kind === "personal" || tab.profile.kind === "named") &&
					tab.control.current().holder === "user"
				) {
					try {
						this.library.save(this.#scope(tab), "history", tab.url, tab.title);
					} catch {
						tab.notice = messages("saveFailed");
					}
				}
			}
		}
		const history = await this.#send<{
			entries?: unknown[];
			currentIndex?: number;
		}>(tab, "Page.getNavigationHistory");
		if (revision !== tab.documentRev || tab.closed) return;
		const entries = Array.isArray(history.entries) ? history.entries : [];
		const index =
			typeof history.currentIndex === "number" ? history.currentIndex : 0;
		tab.canGoBack = index > 0;
		tab.canGoForward = index < entries.length - 1;
	}

	async #navigate(tab: TabRuntime, url: string): Promise<void> {
		if (tab.profile.kind === "task" && isBlockedForTask(url)) {
			throw invalid("args", "browser: private destination blocked", {
				message: messages.message("blockedUrl"),
			});
		}
		tab.loading = true;
		tab.dialog = undefined;
		tab.fileChooser = undefined;
		tab.error = undefined;
		this.#publishTab(tab);
		const result = await this.#send<{
			errorText?: string;
			isDownload?: boolean;
		}>(tab, "Page.navigate", { url });
		// A Content-Disposition attachment cancels navigation with ERR_ABORTED even on success.
		// Only the browser's explicit isDownload signal distinguishes this from an actual navigation error.
		if (result.isDownload || result.errorText) {
			tab.loading = false;
			tab.error = result.isDownload ? undefined : result.errorText;
			this.#publishTab(tab);
		}
	}

	async #reload(tab: TabRuntime): Promise<void> {
		tab.loading = true;
		tab.dialog = undefined;
		tab.fileChooser = undefined;
		this.#publishTab(tab);
		await this.#send(tab, "Page.reload", { ignoreCache: false });
	}

	async #historyMove(
		tab: TabRuntime,
		delta: number,
		signal?: AbortSignal,
	): Promise<void> {
		const history = await this.#send<{
			entries?: { id?: number }[];
			currentIndex?: number;
		}>(tab, "Page.getNavigationHistory");
		const entries = Array.isArray(history.entries) ? history.entries : [];
		const index =
			typeof history.currentIndex === "number" ? history.currentIndex : 0;
		const next = index + delta;
		const entry = entries[next];
		if (signal?.aborted || entry === undefined || typeof entry.id !== "number")
			return;
		tab.loading = true;
		this.#publishTab(tab);
		await this.#send(tab, "Page.navigateToHistoryEntry", { entryId: entry.id });
	}

	async #closeTab(tab: TabRuntime): Promise<void> {
		if (tab.closed) return;
		tab.closed = true;
		this.#dropReview(tab);
		tab.abort?.abort();
		this.#tabs.delete(tab.id);
		tab.profile.tabs.delete(tab.id);
		this.#profilesChanged();
		tab.profile.sessions.delete(tab.sessionId);
		for (const viewer of tab.viewers) viewer.sendJson({ type: "closed" });
		tab.viewers.clear();
		await this.#stopScreencast(tab).catch(() => undefined);
		await tab.profile.runtime.cdp
			.send("Target.closeTarget", { targetId: tab.targetId })
			.catch(() => undefined);
		this.#notify(tab.session);
		await rm(join(tab.profile.dir, "uploads", tab.id), {
			recursive: true,
			force: true,
		}).catch(() => undefined);
		if (tab.profile.kind === "task" && tab.profile.tabs.size === 0) {
			await this.#disposeProfile(tab.profile, true);
		}
	}

	async #disposeProfile(
		profile: ProfileRuntime,
		removeDir: boolean,
	): Promise<void> {
		if (profile.disposed) return this.#closing.get(profile.key);
		profile.disposed = true;
		const done = this.#stopProfile(profile, removeDir);
		this.#closing.set(profile.key, done);
		try {
			await done;
		} finally {
			this.#closing.delete(profile.key);
		}
	}
	async #stopProfile(profile: ProfileRuntime, removeDir: boolean) {
		this.#profiles.delete(profile.key);
		this.#profilesChanged();
		for (const tabId of profile.tabs) {
			const tab = this.#tabs.get(tabId);
			if (tab === undefined) continue;
			tab.closed = true;
			this.#dropReview(tab);
			tab.abort?.abort();
			this.#tabs.delete(tabId);
			for (const viewer of tab.viewers) viewer.sendJson({ type: "closed" });
			tab.viewers.clear();
			this.#notify(tab.session);
		}
		profile.tabs.clear();
		profile.sessions.clear();
		profile.runtime.cdp.close();
		await stopChromium(profile.runtime.process);
		await rm(profile.downloadsDir, { recursive: true, force: true }).catch(
			() => {},
		);
		if (!removeDir)
			await rm(join(profile.dir, "uploads"), {
				recursive: true,
				force: true,
			}).catch(() => undefined);
		profile.unlock();
		if (removeDir)
			await rm(profile.dir, {
				recursive: true,
				force: true,
				maxRetries: 3,
			}).catch(() => undefined);
	}

	// ------------------------------------------------------------------------------------------------------------
	// CDP events
	// ------------------------------------------------------------------------------------------------------------

	#onProfileEvent(
		profile: ProfileRuntime,
		event: {
			readonly method: string;
			readonly params: Record<string, unknown>;
			readonly sessionId?: string;
		},
	): void {
		if (event.method === "Target.targetCreated") {
			const info = event.params.targetInfo;
			if (
				isRecord(info) &&
				info.type === "page" &&
				typeof info.openerId === "string"
			) {
				void this.#adoptPopup(profile, info).catch(() => undefined);
			}
			return;
		}
		if (event.method === "Target.targetDestroyed") {
			const targetId =
				typeof event.params.targetId === "string"
					? event.params.targetId
					: undefined;
			if (targetId === undefined) return;
			const tab = [...this.#tabs.values()].find(
				(each) => each.targetId === targetId && each.profile === profile,
			);
			if (tab !== undefined) void this.#onTargetDestroyed(tab);
			return;
		}
		if (
			event.method === "Browser.downloadWillBegin" ||
			event.method === "Browser.downloadProgress"
		) {
			this.#onDownload(profile, event.method, event.params);
			return;
		}
		if (event.sessionId === undefined) return;
		const tabId = profile.sessions.get(event.sessionId);
		const tab = tabId === undefined ? undefined : this.#tabs.get(tabId);
		if (tab !== undefined) this.#onTabEvent(tab, event);
	}

	#canRecord(tab: TabRuntime) {
		return (
			!tab.skipLoad &&
			!tab.privateMode &&
			(tab.profile.kind === "personal" || tab.profile.kind === "named") &&
			tab.control.current().holder === "user"
		);
	}

	#finishLoad(tab: TabRuntime): void {
		tab.loading = false;
		tab.skipLoad = false;
		this.#resumeScreencast(tab);
		// 关闭或连续跳转可能销毁旧页面的执行上下文。
		void this.#refreshMeta(tab)
			.then(() => this.#publishTab(tab))
			.catch(() => undefined);
	}

	#onTabEvent(
		tab: TabRuntime,
		event: {
			readonly method: string;
			readonly params: Record<string, unknown>;
		},
	): void {
		const params = event.params;
		switch (event.method) {
			case "Page.frameNavigated": {
				const frame = params.frame;
				if (!isRecord(frame) || frame.parentId !== undefined) return;
				if (this.sharing.status(tab.id)) this.#takeControl(tab);
				this.#dropReview(tab);
				tab.documentRev += 1;
				tab.scrolled = false;
				tab.world = undefined;
				tab.findActive = false;
				tab.title = "";
				tab.lastFrame = undefined;
				const failure =
					typeof frame.unreachableUrl === "string"
						? frame.unreachableUrl
						: undefined;
				tab.pendingVisit = !failure && this.#canRecord(tab);
				tab.url =
					failure ?? (typeof frame.url === "string" ? frame.url : tab.url);
				tab.origin = originOf(tab.url);
				tab.dialog = undefined;
				tab.fileChooser = undefined;
				if (!failure) tab.error = undefined;
				if (tab.grantedOrigin !== undefined && tab.grantedOrigin !== tab.origin)
					this.#takeControl(tab);
				// 从前进后退缓存恢复时，停止加载事件可能先到，恢复的文档不会再次触发 load。
				if (params.type === "BackForwardCacheRestore") {
					this.#finishLoad(tab);
				} else {
					tab.loading = true;
					this.#resumeScreencast(tab);
				}
				this.#publishTab(tab);
				return;
			}
			case "Page.frameStartedLoading": {
				if (params.frameId !== tab.targetId) return;
				if (this.sharing.status(tab.id)) this.#takeControl(tab);
				tab.skipLoad =
					tab.privateMode || tab.control.current().holder !== "user";
				tab.loading = true;
				this.#publishTab(tab);
				return;
			}
			case "Page.frameStoppedLoading":
			case "Page.loadEventFired": {
				if (params.frameId && params.frameId !== tab.targetId) return;
				this.#finishLoad(tab);
				return;
			}
			case "Page.navigatedWithinDocument": {
				if (params.frameId === tab.targetId && typeof params.url === "string") {
					if (this.sharing.status(tab.id)) this.#takeControl(tab);
					this.#dropReview(tab);
					tab.pendingVisit = this.#canRecord(tab);
					tab.url = params.url;
					void this.#refreshMeta(tab)
						.then(() => this.#publishTab(tab))
						.catch(() => {});
					tab.origin = originOf(params.url);
					this.#publishTab(tab);
				}
				return;
			}
			case "Page.javascriptDialogOpening": {
				if (this.sharing.status(tab.id)) this.#takeControl(tab);
				const kind = typeof params.type === "string" ? params.type : "alert";
				this.#dropReview(tab);
				tab.dialog = {
					request: randomUUID(),
					kind:
						kind === "confirm" || kind === "prompt" || kind === "beforeunload"
							? kind
							: "alert",
					message: typeof params.message === "string" ? params.message : "",
					...(typeof params.defaultPrompt === "string"
						? { defaultPrompt: params.defaultPrompt }
						: {}),
				};
				tab.abort?.abort();
				this.#publishTab(tab);
				return;
			}
			case "Page.javascriptDialogClosed": {
				tab.dialog = undefined;
				this.#publishTab(tab);
				return;
			}
			case "Page.fileChooserOpened": {
				if (params.frameId !== tab.targetId) {
					if (typeof params.backendNodeId === "number")
						void this.#send(tab, "DOM.setFileInputFiles", {
							files: [],
							backendNodeId: params.backendNodeId,
						}).catch(() => {});
					return;
				}
				this.#takeControl(tab);
				tab.fileChooser = {
					request: randomUUID(),
					mode: typeof params.mode === "string" ? params.mode : "selectSingle",
					multiple: params.mode === "selectMultiple",
					backendNodeId:
						typeof params.backendNodeId === "number" ? params.backendNodeId : 0,
				};
				tab.abort?.abort();
				this.#publishTab(tab);
				return;
			}
			case "Page.screencastFrame": {
				if (typeof params.data !== "string") return;
				if (tab.screencast) this.#sendFrame(tab, params.data);
				const frameSession = params.sessionId;
				if (typeof frameSession === "number") {
					void this.#send(tab, "Page.screencastFrameAck", {
						sessionId: frameSession,
					}).catch(() => undefined);
				}
				if (tab.viewers.size === 0) {
					this.#clearFind(tab);
					void this.#stopScreencast(tab);
				}
				return;
			}
			default:
				return;
		}
	}

	async #adoptPopup(
		profile: ProfileRuntime,
		info: Record<string, unknown>,
	): Promise<void> {
		const opener = [...this.#tabs.values()].find(
			(tab) => tab.targetId === info.openerId && tab.profile === profile,
		);
		if (opener === undefined) return;
		const targetId =
			typeof info.targetId === "string" ? info.targetId : undefined;
		if (targetId === undefined) return;
		const attached = await profile.runtime.cdp.send<{ sessionId: string }>(
			"Target.attachToTarget",
			{
				targetId,
				flatten: true,
			},
		);
		if (profile.disposed || opener.closed || this.#disposed) {
			await profile.runtime.cdp
				.send("Target.closeTarget", { targetId })
				.catch(() => {});
			return;
		}
		const id = String(uuidv7()) as TabId;
		const url = typeof info.url === "string" ? info.url : BLANK_URL;
		const tab: TabRuntime = {
			id,
			session: opener.session,
			ownerId: opener.ownerId,
			profile,
			targetId,
			sessionId: attached.sessionId,
			createdBy: "person",
			taskId: opener.taskId,
			control: new ControlArbiter(opener.taskId),
			creatorRun: opener.creatorRun,
			closeAt: opener.closeAt,
			privateMode: opener.privateMode,
			closed: false,
			state: "starting",
			title: "",
			url,
			origin: originOf(url),
			loading: true,
			canGoBack: false,
			canGoForward: false,
			documentRev: 0,
			viewport: { ...opener.viewport },
			scale: opener.scale,
			dialog: undefined,
			fileChooser: undefined,
			error: undefined,
			notice: undefined,
			viewers: new Set(),
			screencast: false,
			frameSeq: 0,
			lastFrame: undefined,
			abort: undefined,
		};
		this.#tabs.set(id, tab);
		profile.tabs.add(id);
		this.#profilesChanged();
		profile.sessions.set(attached.sessionId, id);
		// 先把窗口交给来源页所在的工作区，登录跳转或慢页面不必等加载完成才显示。
		this.#publishTab(tab);
		for (const viewer of opener.viewers) {
			if (viewer.visible?.() !== false)
				viewer.sendJson({ type: "popup", tab: id });
		}
		await this.#initializeTab(tab);
		this.#publishTab(tab);
	}

	async #onTargetDestroyed(tab: TabRuntime): Promise<void> {
		if (tab.closed) return;
		tab.closed = true;
		this.#dropReview(tab);
		tab.abort?.abort();
		this.#tabs.delete(tab.id);
		tab.profile.tabs.delete(tab.id);
		this.#profilesChanged();
		tab.profile.sessions.delete(tab.sessionId);
		for (const viewer of tab.viewers) viewer.sendJson({ type: "closed" });
		tab.viewers.clear();
		this.#notify(tab.session);
		await rm(join(tab.profile.dir, "uploads", tab.id), {
			recursive: true,
			force: true,
		}).catch(() => undefined);
		if (tab.profile.kind === "task" && tab.profile.tabs.size === 0) {
			await this.#disposeProfile(tab.profile, true);
		}
	}

	#onDownload(
		profile: ProfileRuntime,
		method: string,
		params: Record<string, unknown>,
	): void {
		const begin = method === "Browser.downloadWillBegin";
		const from = begin
			? [...profile.tabs]
					.map((id) => this.#tabs.get(id))
					.find((tab) => tab?.targetId === params.frameId)
			: undefined;
		profile.downloads.event(params, begin, from?.session);
	}

	// ------------------------------------------------------------------------------------------------------------
	// Reading, acting and input
	// ------------------------------------------------------------------------------------------------------------

	async #readPage(tab: TabRuntime, maxLength = 20_000): Promise<PageText> {
		const revision = tab.documentRev;
		const data = await this.#evalJson<{
			title?: string;
			url?: string;
			origin?: string;
			text?: string;
		}>(tab, TEXT_EXPRESSION);
		const text = data?.text ?? "";
		const limit = Math.max(200, Math.min(200_000, maxLength));
		const elements = await this.#readElements(tab);
		if (!data || tab.documentRev !== revision)
			throw invalid("args", "browser: page changed", {
				message: messages.message("staleDocument"),
			});
		return {
			tab: tab.id,
			url: data?.url ?? tab.url,
			title: data?.title ?? tab.title,
			origin: data?.origin ?? tab.origin,
			documentRev: tab.documentRev,
			text: text.slice(0, limit),
			truncated: text.length > limit,
			elements,
		};
	}

	async #readElements(tab: TabRuntime): Promise<ElementInfo[]> {
		const data = await this.#evalJson<{ elements?: ElementInfo[] }>(
			tab,
			ELEMENTS_EXPRESSION,
		);
		return Array.isArray(data?.elements) ? data.elements : [];
	}

	// A grant covers the current page, not the person's earlier session history. Even a temporary tab can
	// contain personal visits after a takeover. Only a never-handed-off agent tab has agent-only history.
	#agentHistory(tab: TabRuntime) {
		return (
			tab.profile.kind === "task" &&
			tab.createdBy === "agent" &&
			tab.control.current().epoch === 1
		);
	}

	#targetRect(tab: TabRuntime, ref: string) {
		return this.#evalJson<Rect>(
			tab,
			`(()=>{const el=globalThis.__hooty?.refs.get(${JSON.stringify(ref)});if(!el?.isConnected||el.matches('${SENSITIVE}'))return;const {x,y,width,height}=el.getBoundingClientRect();if(!el.contains(document.elementFromPoint(x+width/2,y+height/2)))return;return JSON.stringify({x,y,width,height});})()`,
		).catch(() => undefined);
	}
	async #performAct(
		tab: TabRuntime,
		action: ActInput,
		signal: AbortSignal,
		step: number,
	): Promise<void> {
		if (signal.aborted) return;
		if (
			(action.kind === "back" || action.kind === "forward") &&
			!this.#agentHistory(tab)
		) {
			throw forbidden("browser: personal history is not shared", {
				message: messages.message("historyBlocked"),
			});
		}
		if ("ref" in action || action.kind === "press") {
			const revision = tab.documentRev;
			const request = randomUUID();
			const origin = tab.origin;
			const url = tab.url;
			if ("ref" in action && action.kind !== "click") {
				const rect = await this.#targetRect(tab, action.ref);
				if (signal.aborted) return;
				if (revision !== tab.documentRev)
					throw invalid("args", "browser: stale document", {
						message: messages.message("staleDocument"),
					});
				if (rect)
					this.#activity(tab).point(
						step,
						rect,
						tab.control.current().epoch,
						revision,
						tab.viewport,
					);
			}
			const unsafe = await this.#evalJson<
				boolean | { manual: boolean; label: string }
			>(
				tab,
				guardExpression(
					request,
					SENSITIVE,
					"ref" in action ? action.ref : undefined,
					action.kind === "press" ? action.key : undefined,
					action.kind === "click",
				),
			);
			if (signal.aborted) return;
			if (revision !== tab.documentRev)
				throw invalid("args", "browser: stale document", {
					message: messages.message("staleDocument"),
				});
			if (
				unsafe &&
				typeof unsafe === "object" &&
				origin &&
				url === tab.url &&
				!tab.loading
			)
				throw new ApprovalNeeded({
					request,
					origin,
					label: unsafe.label
						.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
						.slice(0, 100),
					manual: unsafe.manual,
					expires: Date.now() + 90000,
				});
			if (unsafe !== false)
				throw forbidden("browser: ask the user to handle this step", {
					message: messages.message("sensitive"),
				});
		}
		switch (action.kind) {
			case "click": {
				const revision = tab.documentRev;
				const point = await this.#evalJson<{
					x: number;
					y: number;
					rect: Rect;
				} | null>(tab, clickExpression(action.ref));
				if (
					revision !== tab.documentRev ||
					point === null ||
					point === undefined
				) {
					throw invalid("args", "browser: element not found", {
						message: messages.message("noElement"),
					});
				}
				if (signal.aborted) return;
				this.#activity(tab).point(
					step,
					point.rect,
					tab.control.current().epoch,
					revision,
					tab.viewport,
				);
				await this.#mouseClick(tab, point.x, point.y, signal);
				return;
			}
			case "fill": {
				const result = await this.#evalJson<string>(
					tab,
					fillExpression(action.ref, action.text),
				);
				if (result !== "ok")
					throw invalid("args", "browser: element not found", {
						message: messages.message("noElement"),
					});
				return;
			}
			case "select": {
				const result = await this.#evalJson<string>(
					tab,
					selectExpression(action.ref, action.value),
				);
				if (result !== "ok")
					throw invalid("args", "browser: element not found", {
						message: messages.message("noElement"),
					});
				return;
			}
			case "check": {
				const result = await this.#evalJson<string>(
					tab,
					checkExpression(action.ref, action.checked),
				);
				if (result !== "ok")
					throw invalid("args", "browser: element not found", {
						message: messages.message("noElement"),
					});
				return;
			}
			case "scroll": {
				await this.#evalJson<string>(
					tab,
					scrollExpression(action.dx, action.dy),
				);
				return;
			}
			case "press": {
				await this.#dispatchKey(tab, action.key, "", 0);
				return;
			}
			case "wait": {
				await sleep(action.ms, undefined, { signal }).catch(() => undefined);
				return;
			}
			case "back": {
				await this.#historyMove(tab, -1, signal);
				return;
			}
			case "forward": {
				await this.#historyMove(tab, 1, signal);
				return;
			}
			case "reload": {
				await this.#reload(tab);
				return;
			}
			case "navigate": {
				const target = normalizeHttpUrl(action.url);
				if (target === undefined)
					throw invalid("args", "browser: bad URL", {
						message: messages.message("badUrl"),
					});
				if (
					(tab.grantedOrigin !== undefined &&
						originOf(target) !== tab.grantedOrigin) ||
					(tab.profile.kind === "task" && isBlockedForTask(target))
				) {
					throw invalid("args", "browser: private destination blocked", {
						message: messages.message("blockedUrl"),
					});
				}
				await this.#navigate(tab, target);
				return;
			}
		}
	}

	async #settle(
		tab: TabRuntime,
		signal: AbortSignal,
	): Promise<ActResult["status"]> {
		await sleep(250, undefined, { signal }).catch(() => undefined);
		if (signal.aborted) return "unknown";
		const deadline = Date.now() + 2500;
		while (tab.loading && Date.now() < deadline && !signal.aborted)
			await sleep(100, undefined, { signal }).catch(() => undefined);
		if (signal.aborted) return "unknown";
		await this.#refreshMeta(tab).catch(() => undefined);
		return tab.loading ? "accepted" : "settled";
	}

	async #dispatchInput(tab: TabRuntime, event: InputEvent): Promise<void> {
		if (tab.closed) return;
		switch (event.kind) {
			case "mouse": {
				const type =
					event.type === "move"
						? "mouseMoved"
						: event.type === "down"
							? "mousePressed"
							: "mouseReleased";
				const button = event.button ?? "left";
				const buttons =
					event.buttons ??
					(type === "mousePressed" ? 1 : type === "mouseReleased" ? 0 : 0);
				await this.#send(tab, "Input.dispatchMouseEvent", {
					type,
					x: event.x * tab.scale,
					y: event.y * tab.scale,
					// Blink requires the held button as well as its bit mask for a drag.
					button:
						type !== "mouseMoved"
							? button
							: buttons & 1
								? "left"
								: buttons & 2
									? "right"
									: buttons & 4
										? "middle"
										: "none",
					modifiers: event.modifiers ?? 0,
					buttons,
					clickCount: type === "mouseMoved" ? 0 : 1,
				});
				return;
			}
			case "wheel": {
				await this.#send(tab, "Input.dispatchMouseEvent", {
					type: "mouseWheel",
					// 命中位置随合成画面放大，滚动距离仍按网页的 CSS 像素传递。
					x: event.x * tab.scale,
					y: event.y * tab.scale,
					deltaX: event.deltaX,
					deltaY: event.deltaY,
				});
				return;
			}
			case "key": {
				await this.#dispatchKey(tab, event.key, event.code, event.modifiers);
				return;
			}
			case "text": {
				if (event.text !== "")
					await this.#send(tab, "Input.insertText", { text: event.text });
				return;
			}
		}
	}

	async #mouseClick(
		tab: TabRuntime,
		x: number,
		y: number,
		signal: AbortSignal,
	): Promise<void> {
		// 元素定位与人工输入共用网页坐标，统一在派发时换算。
		for (const type of ["move", "down", "up"] as const) {
			if (signal.aborted) return;
			await this.#dispatchInput(tab, { kind: "mouse", type, x, y });
		}
	}

	async #dispatchKey(
		tab: TabRuntime,
		key: string,
		code: string,
		modifiers: number,
	): Promise<void> {
		const special = Object.hasOwn(SPECIAL_KEYS, key)
			? SPECIAL_KEYS[key]
			: undefined;
		if (special !== undefined) {
			const base = {
				key: special.key,
				code: code === "" ? special.code : code,
				windowsVirtualKeyCode: special.virtualKey,
				nativeVirtualKeyCode: special.virtualKey,
				modifiers,
			};
			await this.#send(tab, "Input.dispatchKeyEvent", {
				type: "keyDown",
				...base,
				...(special.text === undefined ? {} : { text: special.text }),
			});
			await this.#send(tab, "Input.dispatchKeyEvent", {
				type: "keyUp",
				...base,
			});
			return;
		}
		if (key.length === 1) {
			// Headless Chromium has no platform menu to translate Cmd+A. Supply Blink's
			// editing command on keydown only. It respects focus and a site's preventDefault.
			const all =
				key.toLowerCase() === "a" && (modifiers === 2 || modifiers === 4);
			const base = {
				key,
				code: code || `Key${key.toUpperCase()}`,
				modifiers,
				...(all ? { windowsVirtualKeyCode: 65 } : {}),
			};
			await this.#send(tab, "Input.dispatchKeyEvent", {
				type: all ? "rawKeyDown" : "keyDown",
				...base,
				...(all ? { commands: ["selectAll"] } : {}),
				text: modifiers === 0 ? key : undefined,
			});
			await this.#send(tab, "Input.dispatchKeyEvent", {
				type: "keyUp",
				...base,
			});
			return;
		}
		await this.#send(tab, "Input.insertText", { text: key });
	}

	#sendFrame(tab: TabRuntime, data: string) {
		const jpeg = Buffer.from(data, "base64");
		// Even after Emulation acknowledges the new viewport Chrome can still emit a buffered frame from the
		// previous surface. It is not safe to map input to that image. The cast is acknowledged even if dropped.
		if (
			!fitsViewport(
				jpeg,
				viewportPixels(tab.viewport.width, tab.viewport.height, tab.scale),
			)
		)
			return;
		const frame = Buffer.allocUnsafe(4 + jpeg.length);
		frame.writeUInt32BE(++tab.frameSeq, 0);
		jpeg.copy(frame, 4);
		tab.lastFrame = frame;
		for (const viewer of tab.viewers)
			if (viewer.visible?.() !== false) viewer.sendFrame(frame);
	}
	#applyViewport(tab: TabRuntime) {
		tab.sizeSent = (tab.sizeSent ?? 0) + 1;
		const { viewport, scale } = tab;
		const metrics = { ...viewport, deviceScaleFactor: scale, mobile: false };
		const method = "Emulation.setDeviceMetricsOverride";
		if (scale === 1) return this.#send(tab, method, metrics);
		// Chromium 的串流取自合成表面，单设 deviceScaleFactor 只让截图达到目标倍率。
		// 同一管道依次设置表面尺寸、解除固定取景并按倍率绘制，让画面随页面滚动。
		return Promise.all([
			this.#send(tab, method, {
				...metrics,
				viewport: { x: 0, y: 0, ...viewport, scale: 1 },
			}),
			this.#send(tab, method, { ...metrics, scale, dontSetVisibleSize: true }),
		]);
	}
	// When a screenshot ends, Chromium puts back the size the page had when it began. That undoes a size sent
	// meanwhile, and a page of the wrong size shows no more pictures. Send the current size again.
	async #screenshot(tab: TabRuntime, quality: number) {
		const before = tab.sizeSent;
		try {
			return await this.#send<{ data?: string }>(
				tab,
				"Page.captureScreenshot",
				{ format: "jpeg", quality, fromSurface: true },
			);
		} finally {
			if (tab.sizeSent !== before && !tab.closed)
				void this.#applyViewport(tab)
					.then(() => this.#ensureFrame(tab))
					.catch(() => {});
		}
	}
	#ensureFrame(tab: TabRuntime) {
		clearTimeout(tab.frameTimer);
		if (tab.closed || !tab.viewers.size) return;
		// A static page may not repaint after resize. Ask for one correctly sized still, never overwrite a newer frame.
		tab.frameTimer = setTimeout(() => {
			if (
				tab.closed ||
				!tab.screencast ||
				!tab.viewers.size ||
				tab.lastFrame ||
				tab.dialog
			)
				return;
			const viewport = tab.viewport,
				rev = tab.documentRev;
			void this.#screenshot(tab, 84)
				.then(({ data }) => {
					if (
						data &&
						!tab.closed &&
						tab.screencast &&
						tab.viewport === viewport &&
						rev === tab.documentRev &&
						!tab.lastFrame
					)
						this.#sendFrame(tab, data);
				})
				.catch(() => {});
		}, 180);
		tab.frameTimer.unref();
	}
	async #startScreencast(
		tab: TabRuntime,
		reason: "activate" | "afterScroll" = "activate",
	): Promise<void> {
		if (tab.closed || tab.screencast) return;
		tab.screencast = true;
		const epoch = (tab.castEpoch ?? 0) + 1;
		tab.castEpoch = epoch;
		const stale = () =>
			epoch !== tab.castEpoch || !tab.screencast || tab.closed;
		tab.lastFrame = undefined;
		try {
			if (reason === "activate") {
				await this.#send(tab, "Page.bringToFront");
				if (stale()) return;
				// 从后台恢复时，合成表面可能已变回窗口大小，首帧前要重新应用标签页的视口。
				await this.#applyViewport(tab);
				if (stale()) return;
			}
			await this.#send(tab, "Page.startScreencast", {
				format: "jpeg",
				quality: 84,
				everyNthFrame: 1,
			});
			if (!stale()) this.#ensureFrame(tab);
		} catch {
			if (!stale()) tab.screencast = false;
		}
	}

	// Chromium refuses a screencast while it swaps the page for a navigation. Ask again for the new page.
	#resumeScreencast(tab: TabRuntime) {
		if (!tab.screencast && this.#hasAudience(tab))
			void this.#startScreencast(tab);
	}

	async #stopScreencast(tab: TabRuntime): Promise<void> {
		clearTimeout(tab.frameTimer);
		tab.scrolled = false;
		if (!tab.screencast) return;
		tab.screencast = false;
		tab.lastFrame = undefined;
		await this.#send(tab, "Page.stopScreencast").catch(() => undefined);
	}

	// ------------------------------------------------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------------------------------------------------

	#find(session: string, tabId: TabId): TabRuntime {
		const tab = this.#tabs.get(tabId);
		if (tab === undefined || tab.session !== session || tab.closed) {
			throw invalid("args", "browser: no such tab", {
				message: messages.message("noTab"),
			});
		}
		return tab;
	}

	#requireAgentTab(tab: TabRuntime, taskId: string): void {
		if (
			tab.closed ||
			(tab.grantUntil && Date.now() >= tab.grantUntil) ||
			!tab.control.canAgentUse(taskId)
		)
			throw forbidden("browser: not granted to this task", {
				message: messages.message("noGrant"),
			});
		if (tab.privateMode)
			throw forbidden("browser: private mode", {
				message: messages.message("privateBlocked"),
			});
	}

	#requireEpoch(tab: TabRuntime, taskId: string, epoch: number): void {
		this.#requireAgentTab(tab, taskId);
		if (tab.control.current().epoch !== epoch)
			throw forbidden("browser: person has taken over", {
				message: messages.message("controlLost"),
			});
	}

	#dropReview(tab: TabRuntime) {
		const review = tab.review;
		if (!review) return;
		clearTimeout(review.timer);
		tab.review = undefined;
		if (
			!tab.closed &&
			!tab.dialog &&
			!review.info.manual &&
			tab.world !== undefined
		)
			void this.#evalJson(
				tab,
				decisionExpression(review.info.request, false),
			).catch(() => {});
	}
	async decide(
		session: string,
		tabId: TabId,
		request: string,
		approve: boolean,
	) {
		const tab = this.#find(session, tabId);
		const review = tab.review;
		const stale = () =>
			invalid("args", "browser: stale approval", {
				message: messages.message("approvalStale"),
			});
		if (!review || review.info.request !== request) throw stale();
		const valid = () =>
			!tab.closed &&
			!tab.loading &&
			!tab.dialog &&
			!tab.fileChooser &&
			!tab.privateMode &&
			review.rev === tab.documentRev &&
			tab.control.acceptsInput(review.epoch) &&
			review.url === tab.url &&
			review.info.origin === tab.origin &&
			Date.now() < review.info.expires;
		if (!valid()) {
			this.#dropReview(tab);
			this.#publishTab(tab);
			throw stale();
		}
		if (!approve || review.info.manual) {
			this.#dropReview(tab);
			if (approve) this.setPrivate(session, tabId, true);
			else this.#publishTab(tab);
			return;
		}
		// Consume before sending: a second click, a retry or a late reply cannot repeat this action.
		clearTimeout(review.timer);
		tab.review = undefined;
		tab.deciding = true;
		try {
			const done = await this.#evalJson<boolean>(
				tab,
				decisionExpression(request, true),
				valid,
			);
			if (done !== true) throw stale();
		} finally {
			tab.deciding = false;
			this.#publishTab(tab);
		}
	}
	#takeControl(tab: TabRuntime): ControlState {
		this.sharing.stop(tab.id);
		this.#dropReview(tab);
		tab.grantedOrigin = undefined;
		tab.grantUntil = undefined;
		this.#clearFind(tab);
		if (tab.control.current().holder === "agent") tab.activity?.release();
		const state = tab.control.takeControl();
		tab.notice = undefined;
		tab.abort?.abort();
		tab.abort = undefined;
		this.#publishTab(tab);
		return state;
	}

	#rowOf(tab: TabRuntime): BrowserTab {
		const control = tab.control.current();
		return {
			tab: tab.id,
			title: tab.title,
			url: tab.url,
			origin: tab.origin,
			state: tab.state,
			loading: tab.loading,
			canGoBack: tab.canGoBack,
			canGoForward: tab.canGoForward,
			holder: control.holder,
			agentGranted: control.agentGranted,
			...(this.sharing.status(tab.id)
				? { remote: this.sharing.status(tab.id) }
				: {}),
			...(tab.grantUntil ? { grantUntil: tab.grantUntil } : {}),
			...(tab.closeAt ? { closeAt: tab.closeAt } : {}),
			epoch: control.epoch,
			documentRev: tab.documentRev,
			profile: tab.profile.kind,
			profileId: tab.profile.profileId,
			private: tab.privateMode,
			createdBy: tab.createdBy,
			...(tab.taskId === undefined ? {} : { taskId: tab.taskId }),
			...(tab.error === undefined ? {} : { error: tab.error }),
			...(tab.notice === undefined ? {} : { notice: tab.notice }),
			...(tab.dialog === undefined ? {} : { dialog: tab.dialog }),
			...(tab.review ? { review: tab.review.info } : {}),
			...(tab.fileChooser === undefined
				? {}
				: {
						fileChooser: {
							request: tab.fileChooser.request,
							mode: tab.fileChooser.mode,
							multiple: tab.fileChooser.multiple,
						},
					}),
			viewportWidth: tab.viewport.width,
			viewportHeight: tab.viewport.height,
			viewportScale: tab.scale,
			updatedAt: epochNow(),
		};
	}

	#publishTab(tab: TabRuntime): void {
		if (tab.closed) return;
		const row = this.#rowOf(tab);
		this.#notify(tab.session);
		for (const viewer of tab.viewers) {
			viewer.sendJson({ type: "state", tab: row });
			viewer.sendJson({ type: "control", ...tab.control.current() });
		}
	}

	#notify(session: string): void {
		for (const changed of this.#watchers.get(session) ?? []) changed();
	}

	async #send<T = unknown>(
		tab: TabRuntime,
		method: string,
		params?: Record<string, unknown>,
	): Promise<T> {
		return tab.profile.runtime.cdp.send<T>(method, params, tab.sessionId);
	}

	async #evalJson<T>(
		tab: TabRuntime,
		expression: string,
		valid?: () => boolean,
	): Promise<T | undefined> {
		if (tab.dialog)
			throw invalid("args", "browser: dialog", {
				message: messages.message("dialogBlocked"),
			});
		const rev = tab.documentRev;
		if (tab.world === undefined) {
			const { frameTree } = await this.#send<{
				frameTree: { frame: { id: string } };
			}>(tab, "Page.getFrameTree");
			const { executionContextId } = await this.#send<{
				executionContextId: number;
			}>(tab, "Page.createIsolatedWorld", {
				frameId: frameTree.frame.id,
				worldName: "hooty-browser",
			});
			if (rev !== tab.documentRev) return undefined;
			tab.world = executionContextId;
		}
		if (valid && !valid()) return undefined;
		const result = await this.#send<{ result?: { value?: unknown } }>(
			tab,
			"Runtime.evaluate",
			{
				contextId: tab.world,
				expression,
				returnByValue: true,
				awaitPromise: true,
			},
		);
		const value = result.result?.value;
		if (typeof value !== "string") return undefined;
		try {
			return JSON.parse(value) as T;
		} catch {
			return undefined;
		}
	}
}

const SPECIAL_KEYS: Readonly<
	Record<
		string,
		{
			readonly key: string;
			readonly code: string;
			readonly virtualKey: number;
			readonly text?: string;
		}
	>
> = {
	Enter: { key: "Enter", code: "Enter", virtualKey: 13, text: "\r" },
	Tab: { key: "Tab", code: "Tab", virtualKey: 9 },
	Escape: { key: "Escape", code: "Escape", virtualKey: 27 },
	Backspace: { key: "Backspace", code: "Backspace", virtualKey: 8 },
	Delete: { key: "Delete", code: "Delete", virtualKey: 46 },
	ArrowUp: { key: "ArrowUp", code: "ArrowUp", virtualKey: 38 },
	ArrowDown: { key: "ArrowDown", code: "ArrowDown", virtualKey: 40 },
	ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", virtualKey: 37 },
	ArrowRight: { key: "ArrowRight", code: "ArrowRight", virtualKey: 39 },
	Home: { key: "Home", code: "Home", virtualKey: 36 },
	End: { key: "End", code: "End", virtualKey: 35 },
	PageUp: { key: "PageUp", code: "PageUp", virtualKey: 33 },
	PageDown: { key: "PageDown", code: "PageDown", virtualKey: 34 },
};

/** The default personal profile id, re-exported for the server's object handlers. */
export { personalProfileId };

// Chromium emits baseline or progressive JPEG; read only the length-delimited header up to SOF, never the data.
function fitsViewport(jpeg: Buffer, view: { width: number; height: number }) {
	for (let pos = 2; pos + 9 < jpeg.length && jpeg[pos] === 0xff; ) {
		const marker = jpeg[pos + 1];
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
			return (
				jpeg.readUInt16BE(pos + 5) === view.height &&
				jpeg.readUInt16BE(pos + 7) === view.width
			);
		if (marker === 0xda || marker === 0xd9) break;
		const len = jpeg.readUInt16BE(pos + 2);
		if (len < 2) break;
		pos += len + 2;
	}
	return false;
}
