import { createHmac, randomBytes } from "node:crypto";
// The browser plugin's remote objects on the server: `Browsers { session }` for people and `BrowserTools { session }`
// for the session's own worker, both over the host registry.

import {
	type Admission,
	type AdmitSelf,
	allow,
	type Caller,
	type Ctx,
	constant,
	contribute,
	deny,
	type FacetHost,
	type FollowObserver,
	forbidden,
	ordered,
	PersonId,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	sortedSplices,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	Http,
	OwnerAccess,
} from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { remoteOrigin } from "./attach.ts";
import {
	BrowserDoor,
	BrowserRuns,
	Browsers,
	BrowserTab,
	BrowserTools,
} from "./contract.ts";
import {
	type BrowserHost,
	liveHost,
	type RunningBrowsers,
	RunningBrowsersRegistry,
} from "./host/browser-host.ts";
import { messages } from "./messages.ts";
import {
	attachPath,
	CHROME_PATH,
	chromePreview,
	downloadPath,
	LOCAL_PATH,
	VIEW_PATH,
} from "./own.ts";
import { browserPlugin } from "./plugin.ts";

/** A session's tabs as the host keeps them: the source `Browsers.tabs` lists. */
const BrowserSessionRows = browserPlugin.local("session-rows", {
	version: 3,
	params: { session: SessionId, owner: PersonId },
	members: { rows: ordered(BrowserTab, { key: ["tab"] }) },
});

/** A change of the rows as the source tells it. */
type Told = Parameters<FollowObserver<BrowserTab[]>["advance"]>[0];

/** Serves `Browsers` and its source on `host`: for a person present in the session. */
export function serveBrowsers(host: FacetHost<PiRoamPrincipal>): void {
	// The public Chord principal has no transport provenance. A second, signed HTTP request proves that this
	// sign-in actually reached the server on loopback. The proof is scoped to this plugin life and sign-in.
	const secret = randomBytes(32);
	const proof = (signIn: string) =>
		createHmac("sha256", secret).update(signIn).digest("hex");
	contribute(host, browserPlugin.id("local-access"), (self) =>
		self.contribute(Http, {
			routes: {
				[`GET ${LOCAL_PATH}`]: {
					handler: async (request, ctx) => {
						if (
							(request.provenance.kind !== "local" && !remoteOrigin(request)) ||
							ctx.principal?.kind !== "person" ||
							!ctx.principal.signIn
						)
							return { kind: "error", status: 403 };
						return {
							kind: "json",
							value:
								request.provenance.kind === "local"
									? {
											local: proof(String(ctx.principal.signIn)),
											remote: false,
											chromePreview: chromePreview(),
										}
									: { remote: true, local: "", chromePreview: false },
							headers: { "Cache-Control": "no-store" },
						};
					},
				},
			},
		}),
	);
	host.serve(
		BrowserDoor,
		({ session }, _principal, _admitted, self) => {
			const signIns = self.get(SignIns, {});
			return {
				view: async (_args, ctx) => {
					if (ctx.principal?.kind !== "person" || !ctx.principal.signIn)
						throw forbidden("browser: sign-in required");
					const { url } = await signIns.urlToken(
						{
							signIn: ctx.principal.signIn,
							path: `${VIEW_PATH}/${encodeURIComponent(session)}`,
						},
						ctx,
					);
					return { url };
				},
				enter: async (_args, ctx) => {
					if (ctx.principal?.kind !== "person" || !ctx.principal.signIn)
						throw forbidden("browser: sign-in required");
					const { url } = await signIns.urlToken(
						{ signIn: ctx.principal.signIn, path: LOCAL_PATH },
						ctx,
					);
					return { url };
				},
			};
		},
		{ admit: admitPresent },
	);
	host.serve(BrowserSessionRows, ({ session, owner }, self) => {
		const running = self.registry(RunningBrowsersRegistry);
		return {
			rows: self.ordered(
				async (observer: FollowObserver<BrowserTab[]>, ctx) => {
					const watch = await running.watch(ctx);
					let shown: BrowserTab[] = [];
					let browser: BrowserHost | undefined;
					let unwatch = () => {};
					const tell = (
						next: BrowserTab[],
						ops: Extract<Told, { readonly kind: "value" }>["ops"],
					) => {
						shown = next;
						if (ops.length > 0)
							observer.advance(
								{ kind: "value", value: next, ops, retired: false },
								ctx,
							);
					};
					const changed = () => {
						if (browser === undefined) return;
						const next = browser.tabsOf(session, owner);
						tell(next, sortedSplices(shown, next, BrowserTabOrder));
					};
					const follow = (value: RunningBrowsers, first: boolean) => {
						if (value.kind !== "live" || value.host === browser) return;
						unwatch();
						browser = value.host;
						unwatch = browser.watchTabs(session, changed);
						const next = browser.tabsOf(session, owner);
						if (first) shown = next;
						else tell(next, [["r", next]]);
					};
					follow(watch.value, true);
					watch.start(async (call, context) => {
						if (call.kind === "failed") return observer.advance(call, context);
						follow(call.value, false);
					});
					return {
						value: shown,
						detach: () => {
							unwatch();
							void watch.stop();
						},
					};
				},
			),
		};
	});
	host.serve(
		Browsers,
		({ session }, principal, _admitted, self) => {
			const running = self.registry(RunningBrowsersRegistry);
			if (principal.kind !== "person") throw forbidden("browser: person only");
			const source = self.get(BrowserSessionRows, {
				session,
				owner: principal.person,
			});
			const signIns = self.get(SignIns, {});
			const owner = principal.person;
			const libraryRevision = self.writable(0);
			let detach = () => {};
			self.on(running, ({ value }) => {
				detach();
				const notify = () => libraryRevision.set(libraryRevision.value + 1);
				if (value.kind === "live") {
					detach = value.host.library.watch(owner, notify);
					notify();
				}
			});
			self.open(
				async () => null,
				() => detach(),
			);
			const checked = (tab: BrowserTab["tab"]) => {
				const browser = liveHost(running.value);
				if (!browser.hasTab(session, tab, owner))
					throw forbidden("browser: no such tab", {
						message: messages.message("noTab"),
					});
				return browser;
			};
			return {
				tabs: self.list("tabs", source.rows).value,
				chromeLease: async (_, ctx) => {
					if (
						!chromePreview() ||
						ctx.principal?.kind !== "person" ||
						!ctx.principal.signIn
					)
						throw forbidden("browser: preview unavailable");
					const { url } = await signIns.urlToken(
						{
							signIn: ctx.principal.signIn,
							path: `${CHROME_PATH}/${encodeURIComponent(session)}`,
						},
						ctx,
					);
					return { url };
				},
				environments: async () => ({
					items: liveHost(running.value).environments(session, owner),
				}),
				saveEnvironment: async ({ id, label }) => ({
					id: liveHost(running.value).saveEnvironment(owner, label, id),
				}),
				stopEnvironment: async ({ id, label, remove }) => {
					await liveHost(running.value).stopEnvironment(
						session,
						owner,
						id,
						remove,
						label,
					);
					return null;
				},
				libraryRevision: self.derive([libraryRevision], ([value]) => value),
				data: async () => liveHost(running.value).data(session, owner),
				manage: async ({ action }) => {
					await liveHost(running.value).manage(session, owner, action);
					return null;
				},
				shareTab: async ({ tab, epoch, documentRev, mode, code }) => {
					checked(tab).shareTab(
						session,
						owner,
						tab,
						epoch,
						documentRev,
						mode,
						code,
					);
					return null;
				},
				library: async ({ kind, query, offset, environment }) => {
					const { library } = liveHost(running.value);
					return library.list(
						library.scope(owner, environment),
						kind,
						query,
						offset,
					);
				},
				remember: async ({ on, environment }) => {
					const host = liveHost(running.value);
					host.remember(host.library.scope(owner, environment), on);
					return null;
				},
				clearHistory: async ({ environment }) => {
					const host = liveHost(running.value);
					host.clearHistory(host.library.scope(owner, environment));
					return null;
				},
				forget: async ({ kind, url, environment }) => {
					const { library } = liveHost(running.value);
					library.remove(library.scope(owner, environment), kind, url);
					return null;
				},
				bookmarked: async ({ url, environment }) => {
					const { library } = liveHost(running.value);
					return {
						saved: library.hasBookmark(library.scope(owner, environment), url),
					};
				},
				bookmark: async ({ tab, url, documentRev, on }) => {
					checked(tab).bookmark(session, tab, url, documentRev, on);
					return null;
				},
				find: async ({ tab, epoch, documentRev, query, index }) =>
					checked(tab).userFind(session, tab, epoch, documentRev, query, index),
				open: async ({ url, environment }) => {
					const tab = await liveHost(running.value).userOpen(
						session,
						owner,
						url,
						environment,
					);
					return { tab: tab.tab };
				},
				navigate: async ({ tab, url }) => {
					await checked(tab).userNavigate(session, tab, url);
					return null;
				},
				back: async ({ tab }) => {
					await checked(tab).userBack(session, tab);
					return null;
				},
				forward: async ({ tab }) => {
					await checked(tab).userForward(session, tab);
					return null;
				},
				reload: async ({ tab }) => {
					await checked(tab).userReload(session, tab);
					return null;
				},
				close: async ({ tab }) => {
					await checked(tab).userClose(session, tab);
					return null;
				},
				takeControl: async ({ tab }) => checked(tab).takeControl(session, tab),
				handOff: async ({ tab, taskId, epoch, documentRev }) =>
					checked(tab).handOff(session, tab, taskId, epoch, documentRev),
				setPrivate: async ({ tab, private: privateMode }) =>
					checked(tab).setPrivate(session, tab, privateMode),
				attach: async ({ tab }, ctx) => {
					const signedIn = ctx.principal;
					if (signedIn?.kind !== "person" || signedIn.signIn === undefined) {
						throw forbidden("browser: attaching needs a sign-in", {
							message: messages.message("noSignIn"),
						});
					}
					checked(tab);
					const signed = await signIns.urlToken(
						{ signIn: signedIn.signIn, path: attachPath(session, tab) },
						ctx,
					);
					return { url: signed.url };
				},
				checkReference: async (request) => {
					checked(request.tab).checkReference(session, request);
					return null;
				},
				reference: async (request) =>
					checked(request.tab).reference(session, request),
				text: async ({ tab, maxLength }) =>
					checked(tab).userText(session, tab, maxLength),
				elements: async ({ tab }) => checked(tab).userElements(session, tab),
				respondDialog: async ({ tab, request, accept, promptText }) => {
					await checked(tab).respondDialog(
						session,
						tab,
						request,
						accept,
						promptText,
					);
					return null;
				},
				resize: async ({ tab, width, height }) => {
					await checked(tab).setViewport(session, tab, width, height);
					return null;
				},
				chooseFile: async ({ tab, request, name, mime, data }) =>
					checked(tab).chooseFile(session, tab, request, name, mime, data),
				cancelFileChooser: async ({ tab, request }) => {
					await checked(tab).cancelFileChooser(session, tab, request);
					return null;
				},
				decide: async ({ tab, request, approve }) => {
					await checked(tab).decide(session, tab, request, approve);
					return null;
				},
				downloadUrl: async ({ tab, id }, ctx) => {
					if (
						ctx.principal?.kind !== "person" ||
						!ctx.principal.signIn ||
						!(await checked(tab).downloads(session, tab)).some(
							(item) => item.id === id && item.state === "completed",
						)
					)
						throw forbidden("browser: unavailable download", {
							message: messages.message("downloadUnavailable"),
						});
					const signed = await signIns.urlToken(
						{
							signIn: ctx.principal.signIn,
							path: downloadPath(session, tab, id),
						},
						ctx,
					);
					return { url: signed.url };
				},
				cancelDownload: async ({ tab, id }) => {
					await checked(tab).cancelDownload(session, tab, id);
					return null;
				},
				removeDownload: async ({ tab, id }) => {
					await checked(tab).removeDownload(session, tab, id);
					return null;
				},
				downloads: async ({ tab }) => ({
					downloads: await checked(tab).downloads(session, tab),
				}),
			};
		},
		{
			admit: (params, principal, self) => {
				if (
					principal.kind !== "person" ||
					!principal.signIn ||
					params.local !== proof(principal.signIn)
				)
					return constant(NOT_HERE);
				return admitPresent(params, principal, self);
			},
		},
	);
}

/** Serves `BrowserTools` on `host`: for the session's own worker. */
export function serveBrowserTools(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		BrowserRuns,
		({ session, worker }, _principal, _admitted, self) => {
			const running = self.registry(RunningBrowsersRegistry);
			self.open(
				async () => null,
				() => {
					const current = running.value;
					if (current.kind === "live") current.host.endWorker(session, worker);
				},
			);
			return {
				begin: async ({ taskId, run }) => {
					liveHost(running.value).beginRun(session, taskId, worker, run);
					return null;
				},
				finish: async ({ taskId, run }) => {
					liveHost(running.value).finishRun(session, taskId, worker, run);
					return null;
				},
			};
		},
		{ admit: admitOwnWorker },
	);
	host.serve(
		BrowserTools,
		({ session, run }, _principal, _admitted, self) => {
			const running = self.registry(RunningBrowsersRegistry);
			const browser = (taskId: string): BrowserHost => {
				const current = liveHost(running.value);
				current.checkRun(session, taskId, run);
				return current;
			};
			return {
				list: async ({ taskId }) => ({
					tabs: browser(taskId).agentList(session, taskId),
				}),
				open: async ({ taskId, url }) =>
					browser(taskId).agentOpen(session, taskId, url),
				read: async ({ taskId, tab, maxLength }) =>
					browser(taskId).agentRead(session, taskId, tab, maxLength),
				act: async ({ taskId, tab, action, documentRev }) =>
					browser(taskId).agentAct(session, taskId, tab, action, documentRev),
				screenshot: async ({ taskId, tab }) =>
					browser(taskId).agentScreenshot(session, taskId, tab),
				close: async ({ taskId, tab }) => ({
					closed: await browser(taskId).agentClose(session, taskId, tab),
				}),
				requestUser: async ({ taskId, tab, reason }) => ({
					ok: browser(taskId).requestUser(session, taskId, tab, reason),
				}),
			};
		},
		{ admit: admitOwnWorker },
	);
}

/** The order of a session's tabs: by tab id (unique and never reused). */
const BrowserTabOrder = ordered(BrowserTab, { key: ["tab"] });

/** The denial of a caller not present in the session. */
const NOT_HERE: Admission<never> = deny(
	"browser: not present in this session",
	messages.message("notPresent"),
);

/** A present caller's admission: one value, so an unchanged one re-admits nobody. */
const PRESENT: Admission<Record<string, never>> = allow({});

/** `Browsers`' admission: a person present in session `session`. */
function admitPresent(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	if (principal.kind !== "person") return constant(NOT_HERE);
	const answers = givesTo(self, session, callerOfPrincipal(principal));
	const { owner } = self.get(OwnerAccess, { callerKey: callerKey(principal) });
	return self.derive([answers, owner], ([given, owns]) =>
		owns && Object.hasOwn(given, session) ? PRESENT : NOT_HERE,
	);
}

/** The denial of anyone but the session's own worker. */
const NOT_ITS_WORKER: Admission<never> = deny(
	"browser: a session's own agents only",
);

/** The session's own worker's admission: one value, so an unchanged one re-admits nobody. */
const ADMITTED: Admission<Record<string, never>> = allow({});

/** `BrowserTools`' admission: session `session`'s own worker, while its agents are present there. */
function admitOwnWorker(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	if (principal.kind !== "worker" || principal.session !== session)
		return constant(NOT_ITS_WORKER);
	const answers = givesTo(self, session, { kind: "agent", session });
	return self.derive([answers], ([given]) =>
		Object.hasOwn(given, session) ? ADMITTED : NOT_ITS_WORKER,
	);
}

/** Re-exported so tests can build a caller without importing the server package twice. */
export type { Caller, Ctx, Reference };
