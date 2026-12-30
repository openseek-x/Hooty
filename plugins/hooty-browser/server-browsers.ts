import { createHmac, randomBytes } from "node:crypto";
// The browser plugin's remote objects on the server: `Browsers { session }` for people and `BrowserTools { session }`
// for the session's own worker, both over the host registry.

import {
	type Admission,
	type AdmitSelf,
	allow,
	type Caller,
	type Context,
	type Ctx,
	constant,
	contribute,
	deny,
	type FacetHost,
	type FollowObserver,
	forbidden,
	invalid,
	type JsonValue,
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
import {
	BookmarkState,
	type BrowserScope,
	BrowserStats,
	DocumentText,
	SavedPages,
} from "./own-pages.ts";
import { browserPlugin } from "./plugin.ts";

/** A session's tabs as the host keeps them: the source `Browsers.tabs` lists. */
const BrowserSessionRows = browserPlugin.local("session-rows", {
	version: 3,
	params: { session: SessionId, owner: PersonId },
	members: { rows: ordered(BrowserTab, { key: ["tab"] }) },
});

/** A change of the rows as the source tells it. */
type Told = Parameters<FollowObserver<BrowserTab[]>["advance"]>[0];

/** 把本机读取失败交给订阅者，不能让读者的异常中断触发通知的写操作。 */
function observe<T extends JsonValue>(
	observer: FollowObserver<unknown>,
	ctx: Context,
	watch: (changed: () => void) => () => void,
	read: () => T,
	value = read(),
) {
	const detach = watch(() => {
		let next: T;
		try {
			next = read();
		} catch (error) {
			observer.advance({ kind: "failed", error }, ctx);
			return;
		}
		observer.advance(
			{ kind: "value", value: next, ops: [["r", next]], retired: false },
			ctx,
		);
	});
	return { value, detach };
}

/** 只有通过本机校验并持有会话权限的人可以订阅。 */
function personOf(principal: PiRoamPrincipal) {
	if (principal.kind !== "person") throw forbidden("browser: person only");
	return principal.person;
}

function checkedTab(
	current: RunningBrowsers,
	session: SessionId,
	tab: BrowserTab["tab"],
	owner: PersonId,
) {
	const browser = liveHost(current);
	if (!browser.hasTab(session, tab, owner))
		throw forbidden("browser: no such tab", {
			message: messages.message("noTab"),
		});
	return browser;
}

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
	const admit = (
		params: BrowserScope,
		principal: PiRoamPrincipal,
		self: AdmitSelf,
	) => {
		if (
			principal.kind !== "person" ||
			!principal.signIn ||
			params.local !== proof(principal.signIn)
		)
			return constant(NOT_HERE);
		return admitPresent(params, principal, self);
	};
	host.serve(
		DocumentText,
		({ session, tab, documentRev }, principal, _admitted, self) => {
			const owner = personOf(principal);
			const running = self.registry(RunningBrowsersRegistry);
			return {
				text: self.follow(running, async (current) => {
					const page = await checkedTab(current, session, tab, owner).userText(
						session,
						tab,
					);
					if (page.documentRev !== documentRev)
						throw invalid("args", "browser: page changed", {
							message: messages.message("staleDocument"),
						});
					return { value: page.text, detach: () => {} };
				}),
			};
		},
		{ admit },
	);
	host.serve(
		SavedPages,
		({ environment, kind, query, offset }, principal, _admitted, self) => {
			const owner = personOf(principal);
			const running = self.registry(RunningBrowsersRegistry);
			return {
				page: self.follow(running, async (current, observer, ctx) => {
					const { library } = liveHost(current);
					return observe(
						observer,
						ctx,
						(changed) => library.watch(owner, changed),
						() =>
							library.list(
								library.scope(owner, environment || undefined),
								kind,
								query,
								offset,
							),
					);
				}),
			};
		},
		{ admit },
	);
	host.serve(
		BookmarkState,
		({ environment, url }, principal, _admitted, self) => {
			const owner = personOf(principal);
			const running = self.registry(RunningBrowsersRegistry);
			return {
				saved: self.follow(running, async (current, observer, ctx) => {
					const { library } = liveHost(current);
					return observe(
						observer,
						ctx,
						(changed) => library.watch(owner, changed),
						() =>
							library.hasBookmark(
								library.scope(owner, environment || undefined),
								url,
							),
					);
				}),
			};
		},
		{ admit },
	);
	host.serve(
		BrowserStats,
		({ session }, principal, _admitted, self) => {
			const owner = personOf(principal);
			const running = self.registry(RunningBrowsersRegistry);
			const refresh = self.writable(0);
			let attached: RunningBrowsers | undefined;
			// 初次 on 报告的宿主已在激活时读取，只在宿主替换后重新订阅。
			self.on(running, ({ value }) => {
				if (value !== attached) refresh.set(refresh.value + 1);
			});
			return {
				summary: self.follow(refresh, async (_revision, observer, ctx) => {
					attached = running.value;
					const browser = liveHost(attached);
					const data = await browser.data(session, owner);
					return observe(
						observer,
						ctx,
						(changed) => browser.watchData(owner, changed),
						() => browser.summary(session, owner, data.bytes),
						data,
					);
				}),
				refresh: async () => {
					refresh.set(refresh.value + 1);
					return null;
				},
				manage: async ({ action }) => {
					await liveHost(running.value).manage(session, owner, action);
					refresh.set(refresh.value + 1);
					return null;
				},
			};
		},
		{ admit },
	);
	host.serve(
		Browsers,
		({ session }, principal, _admitted, self) => {
			const running = self.registry(RunningBrowsersRegistry);
			const owner = personOf(principal);
			const source = self.get(BrowserSessionRows, { session, owner });
			const signIns = self.get(SignIns, {});
			const checked = (tab: BrowserTab["tab"]) =>
				checkedTab(running.value, session, tab, owner);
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
				environments: self.follow(running, async (current, observer, ctx) => {
					const browser = liveHost(current);
					return observe(
						observer,
						ctx,
						(changed) => browser.watchData(owner, changed),
						() => browser.environments(session, owner),
					);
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
		{ admit },
	);
}

/** Serves `BrowserTools` on `host`: for the session's own worker. */
// 群委托独占控制权标识，永远不能匹配由真人移交给普通会话的数字标识。
const grantKey = (taskId: string, run: string, person?: string) =>
	person ? `bot-${taskId}-${run}` : taskId;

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
				begin: async ({ taskId, run, person }) => {
					liveHost(running.value).beginRun(
						session,
						grantKey(taskId, run, person),
						worker,
						run,
						person,
					);
					return null;
				},
				finish: async ({ taskId, run, person }) => {
					liveHost(running.value).finishRun(
						session,
						grantKey(taskId, run, person),
						worker,
						run,
					);
					return null;
				},
			};
		},
		{ admit: admitOwnWorker },
	);
	host.serve(
		BrowserTools,
		({ session, run, person }, _principal, _admitted, self) => {
			const running = self.registry(RunningBrowsersRegistry);
			const grant = (taskId: string) => grantKey(taskId, run, person);
			const browser = (taskId: string): BrowserHost => {
				const current = liveHost(running.value);
				current.checkRun(session, grant(taskId), run, person || undefined);
				return current;
			};
			return {
				list: async ({ taskId }) => ({
					tabs: browser(taskId).agentList(session, grant(taskId)),
				}),
				open: async ({ taskId, url }) =>
					browser(taskId).agentOpen(session, grant(taskId), url),
				read: async ({ taskId, tab, maxLength }) =>
					browser(taskId).agentRead(session, grant(taskId), tab, maxLength),
				act: async ({ taskId, tab, action, documentRev }) =>
					browser(taskId).agentAct(
						session,
						grant(taskId),
						tab,
						action,
						documentRev,
					),
				screenshot: async ({ taskId, tab }) =>
					browser(taskId).agentScreenshot(session, grant(taskId), tab),
				close: async ({ taskId, tab }) => ({
					closed: await browser(taskId).agentClose(session, grant(taskId), tab),
				}),
				requestUser: async ({ taskId, tab, reason }) => ({
					ok: browser(taskId).requestUser(session, grant(taskId), tab, reason),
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
