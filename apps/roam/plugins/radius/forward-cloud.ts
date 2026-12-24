// Hooty：这台电脑的端口和云端对账，以及对外分享。
// 哪些端口有网址由这台电脑说了算，整份名单带着上次看到的版本报给云端；谁能看、到什么时候由云端说了算，这里照着显示。
// 对外分享还要在这台电脑上留一份底：是主人在这里确认过的、端口后面还是当时那个程序，访客才进得来。
// 停止分享先在本机生效，云端暂时连不上也不会再放人进来，连上以后接着通知它。
//
// 和云端的来往一次一件，迟到的回答不会盖掉新的。失败了隔一阵再对一次账，越隔越久；开分享、改分享只发一次，不自动重发。

import {
	arr,
	BACKGROUND_CONTEXT,
	type Context,
	checkValue,
	int,
	invalid,
	lit,
	type MessageData,
	nul,
	obj,
	oneOf,
	opt,
	type Schema,
	type Static,
	str,
	union,
	type Watchable,
	type Writable,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	type ForwardId,
	type ForwardLink,
	PASSWORD_MAX,
	PASSWORD_MIN,
	type Share,
	ShareMode,
	type ShareUntil,
} from "@earendil-works/pi-roam/v1/ports";
import type { ShareChange, ShareOpen } from "@earendil-works/pi-roam/v1/server/ports";
import type { RadiusAccessValue } from "./contract.server.ts";
import { noForward, type StoredForward } from "./device-forwards.ts";
import { forwardable, listening, type PortPrograms } from "./forward-ports.ts";
import { messages } from "./messages.ts";
import { radiusPlugin } from "./plugin.ts";
import { isRadiusError, radiusError } from "./problems.ts";
import { Queue } from "./queue.ts";
import { checked, open, radiusRequest } from "./radius-api.ts";

/**
 * 在这台电脑上确认过的分享：哪个端口、当时是哪个程序（`null`：认不出来），和有没有在这里停掉。
 * 云端说能看、这里没有底的，一律不放进来。
 */
const Kept = obj({
	share: str({ max: 64 }),
	forward: str({ max: 24 }),
	port: int(),
	program: union([arr(str()), nul()]),
	ended: union([lit("stopped"), lit("changed"), nul()]),
});
type Kept = Static<typeof Kept>;

export const ForwardShares = radiusPlugin.document("forward-shares", {
	schema: obj({ shares: arr(Kept) }),
	version: 1,
	initial: () => ({ shares: [] }),
	persist: true,
	checkpointWhen: () => true,
});

/** 云端说的一个分享，时间是秒。 */
export const CloudShare = open(
	obj({
		id: str({ min: 1, max: 64 }),
		url: str({ max: 300 }),
		mode: ShareMode,
		state: oneOf("live", "expired", "revoked", "used_up"),
		version: int(),
		expires_at: int(),
	}),
);
type CloudShare = Static<typeof CloudShare>;

/** 云端说的整份名单。 */
export const CloudList = open(
	obj({
		version: int(),
		now: int(),
		modes: opt(str()),
		forwards: arr(
			open(obj({ forward: str(), port: int(), name: str(), url: opt(str()), share: union([CloudShare, nul()]) })),
		),
	}),
);
type CloudList = Static<typeof CloudList>;

/** 现在连着的云端：用谁的登录、这台电脑的编号、能用哪几种分享（`null`：它没说，那就不对账也不分享）；断开时 `context` 结束。 */
export type CloudLink = {
	readonly access: RadiusAccessValue;
	readonly server: string;
	readonly modes: readonly ShareMode[] | null;
	readonly context: Context;
};

/** 界面要看的：和云端对账得怎样，每个端口最近的分享，每个端口上有没有程序。 */
export type CloudView = {
	readonly state: ForwardLink["state"] | undefined;
	readonly modes: readonly ShareMode[];
	readonly shares: ReadonlyMap<string, Share>;
	readonly serving: ReadonlyMap<number, boolean>;
};

export const NOTHING: CloudView = { state: undefined, modes: [], shares: new Map(), serving: new Map() };

export type CloudParts = {
	readonly rows: Watchable<readonly StoredForward[]>;
	readonly kept: {
		readonly value: { readonly shares: readonly Kept[] };
		change(edit: (draft: { shares: Kept[] }) => void, context: Context): Promise<unknown>;
	};
	readonly view: Writable<CloudView>;
	readonly programs: PortPrograms;
	/** Hooty 自己的端口。 */
	ownPort(): number | undefined;
	/** 有没有人在看端口列表。 */
	watched(): boolean;
};

/** 有分享开着时，多久对一次账：流量用完了、在别处被停掉了，这里才知道。 */
const REFRESH_MS = 60_000;
/** 对账失败后多久再试，每次加倍。 */
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 5 * 60_000;
/** 名单对不上时最多重来几次。 */
const STALE_TRIES = 3;
/** 多久看一次端口上有没有程序。 */
const LOOK_MS = 10_000;
/** 一次能定的最长时间。 */
const TIMER_MAX_MS = 2 ** 31 - 1;

/** 见文件开头。 */
export class ForwardCloud {
	readonly #parts: CloudParts;
	readonly #queue = new Queue();
	#link: CloudLink | undefined;
	#list: CloudList | undefined;
	/** 云端的时钟比这台电脑快多少毫秒。 */
	#ahead = 0;
	#failed = false;
	#fails = 0;
	#waiting: Promise<void> | undefined;
	#retry: NodeJS.Timeout | undefined;
	#expiry: NodeJS.Timeout | undefined;
	#looks: NodeJS.Timeout | undefined;
	#serving: ReadonlyMap<number, boolean> = new Map();
	/** 这次运行里亲眼看着没断过的分享：认不出程序时靠它。 */
	readonly #witnessed = new Set<string>();
	#over = false;

	constructor(parts: CloudParts) {
		this.#parts = parts;
	}

	/** 连上了：马上对一次账。 */
	connected(link: CloudLink): void {
		this.#link = link;
		this.#failed = false;
		this.#fails = 0;
		this.#show();
		void this.sync();
	}

	/** 断开了。上次看到的样子留着。 */
	disconnected(): void {
		if (this.#link === undefined) return;
		this.#link = undefined;
		clearTimeout(this.#retry);
		this.#show();
	}

	/** 换了账号或者云端：以前看到的都不算了。 */
	forget(): void {
		this.disconnected();
		this.#list = undefined;
		this.#show();
	}

	/** 不用了，定时器都停掉。 */
	dispose(): void {
		this.#over = true;
		for (const timer of [this.#retry, this.#expiry, this.#looks]) clearTimeout(timer);
	}

	/** 和云端对一次账，做完（或者失败了、没连着）返回。还没轮到的只排一个。 */
	sync(): Promise<void> {
		this.#waiting ??= this.#queue.run(async () => {
			this.#waiting = undefined;
			const link = this.#link;
			if (link === undefined || link.modes === null || this.#over) return;
			clearTimeout(this.#retry);
			try {
				await this.#exchange(link);
				this.#failed = false;
				this.#fails = 0;
			} catch (error) {
				if (link !== this.#link) return;
				this.#failed = true;
				this.#fails++;
				console.warn(`radius: 端口没和云端对上，第 ${this.#fails} 次: ${wordsOf(error)}`);
			}
			this.#show();
			if (this.#failed) this.#again(backoff(this.#fails));
			else if ([...this.#parts.view.value.shares.values()].some(({ state }) => state === "live"))
				this.#again(REFRESH_MS);
		});
		return this.#waiting;
	}

	#again(ms: number): void {
		clearTimeout(this.#retry);
		if (this.#over || this.#link === undefined) return;
		this.#retry = setTimeout(() => void this.sync(), ms);
		this.#retry.unref();
	}

	/** 名单报上去，再把不该开着的分享停掉。只在队里调。 */
	async #exchange(link: CloudLink): Promise<void> {
		let list = await this.#read(link);
		for (let tries = 0; ; tries++) {
			const wanted = this.#wanted();
			if (sameList(list, wanted)) break;
			const response = await this.#ask(link, "PUT", "forwards", { base: list.version, forwards: wanted });
			if (response.status === 409 && tries < STALE_TRIES) {
				await response.body?.cancel();
				list = await this.#read(link);
				continue;
			}
			list = this.#checked(await answered(response));
			break;
		}
		// 主人在这里停掉的，还有这里没有底的（开的时候回答丢了，或者数据是从别处恢复来的）。
		for (const { share } of list.forwards) {
			if (share?.state !== "live") continue;
			const kept = this.#keptOf(share.id);
			if (kept !== undefined && kept.ended === null) continue;
			await this.#remove(link, share.id);
			share.state = "revoked";
		}
		this.#list = list;
		const named = new Set(list.forwards.map(({ share }) => share?.id));
		if (this.#parts.kept.value.shares.some(({ share }) => !named.has(share)))
			await this.#parts.kept.change((draft) => {
				draft.shares = draft.shares.filter(({ share }) => named.has(share));
			}, link.context);
	}

	/** 该报给云端的：能有网址的端口。 */
	#wanted(): { forward: ForwardId; port: number; name: string }[] {
		return this.#parts.rows.value
			.filter(({ port }) => forwardable(port) && port !== this.#parts.ownPort())
			.map(({ forward, port, name }) => ({ forward, port, name }));
	}

	async #read(link: CloudLink): Promise<CloudList> {
		return this.#checked(await answered(await this.#ask(link, "GET", "forwards")));
	}

	#checked(answer: unknown): CloudList {
		const list = checked(CloudList, answer);
		this.#ahead = list.now * 1000 - Date.now();
		return list;
	}

	async #remove(link: CloudLink, share: string): Promise<void> {
		const response = await this.#ask(link, "DELETE", `shares/${encodeURIComponent(share)}`);
		await response.body?.cancel();
		// 早就没有了也算停掉。
		if (!response.ok && response.status !== 404)
			throw radiusError(messages.message("radiusFailed"), `Radius answered ${response.status}`);
	}

	async #ask(
		{ access, server, context }: CloudLink,
		method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
		path: string,
		body?: object,
	): Promise<Response> {
		const bearer = await access.token(context);
		return radiusRequest(
			access.gateway,
			bearer,
			method,
			`/v1/servers/${encodeURIComponent(server)}/${path}`,
			context,
			body,
		);
	}

	#keptOf(share: string): Kept | undefined {
		return this.#parts.kept.value.shares.find((one) => one.share === share);
	}

	// ---- 主人的动作 ----

	/** 主人确认过以后开一个分享。 */
	open(request: ShareOpen, context: Context): Promise<Share> {
		return this.#queue.run(async () => {
			const link = this.#ready(request.mode);
			const row = this.#parts.rows.value.find(({ forward }) => forward === request.forward);
			if (row === undefined) throw noForward(request.forward);
			if (row.port !== request.port) throw refusal("shareStale", "the forward's port changed");
			this.#checkPort(row.port);
			if (request.mode === "password") checkPassword(request.password ?? "");
			const program = await this.#parts.programs.now(row.port);
			if (program.kind === "none") throw refusal("shareNotRunning", `nothing listens on port ${row.port}`, row.port);
			if (program.kind === "known" && program.pids.includes(process.pid))
				throw refusal("ownPort", "own port", row.port);
			const bounded = both(link, context);
			// 刚开的端口云端可能还不知道。
			if (!this.#list?.forwards.some(({ forward, port }) => forward === row.forward && port === row.port))
				await this.#exchange(bounded);
			const response = await this.#ask(bounded, "POST", `forwards/${encodeURIComponent(row.forward)}/shares`, {
				port: row.port,
				mode: request.mode,
				...(request.mode === "password" ? { password: request.password } : {}),
				...untilOf(request.until),
				...(request.replaces === undefined ? {} : { replaces: request.replaces }),
			}).catch((error: unknown) => {
				// 回答丢了，云端可能已经开了：对一次账，这里没有底的会停掉。
				void this.sync();
				throw error;
			});
			const made = checked(CloudShare, await this.#accepted(response));
			this.#witnessed.add(made.id);
			await this.#parts.kept.change((draft) => {
				draft.shares = draft.shares.filter(({ forward }) => forward !== row.forward);
				draft.shares.push({
					share: made.id,
					forward: row.forward,
					port: row.port,
					program: program.kind === "known" ? [...program.who] : null,
					ended: null,
				});
				// 主人已经不等了也要留底：云端那边已经开了。
			}, link.context);
			return this.#took(row.forward, made);
		});
	}

	/** 改期限或者重设密码。 */
	change(request: ShareChange, context: Context): Promise<Share> {
		return this.#queue.run(async () => {
			const link = this.#ready(undefined);
			if (this.#keptOf(request.share)?.ended !== null) throw refusal("shareStale", "the share ended");
			if (request.password !== undefined) checkPassword(request.password);
			const response = await this.#ask(both(link, context), "PATCH", `shares/${encodeURIComponent(request.share)}`, {
				version: request.version,
				...(request.password === undefined ? {} : { password: request.password }),
				...(request.until === undefined ? {} : untilOf(request.until)),
			});
			return this.#took(request.forward, checked(CloudShare, await this.#accepted(response)));
		});
	}

	/** 停掉分享：先在这里生效，再告诉云端。云端暂时没听到的，以后对账时接着说。 */
	async stop(share: string, context: Context): Promise<void> {
		await this.#end([share], "stopped", context);
		await this.sync();
	}

	/** 关闭远程访问时停掉全部分享，以后再打开也不恢复。 */
	async stopAll(link: Omit<CloudLink, "modes">, context: Context): Promise<void> {
		const open = this.#parts.kept.value.shares.filter(({ ended }) => ended === null).map(({ share }) => share);
		if (open.length === 0) return;
		await this.#end(open, "stopped", context);
		await this.#queue.run(async () => {
			// 没停成的留着底，下次连上对账时再停。
			for (const share of open) await this.#remove({ ...link, modes: null }, share);
		});
	}

	async #end(shares: readonly string[], why: "stopped" | "changed", context: Context): Promise<void> {
		await this.#parts.kept.change((draft) => {
			for (const one of draft.shares) if (shares.includes(one.share) && one.ended === null) one.ended = why;
		}, context);
		this.#show();
	}

	/** 现在能不能分享；不能就说清楚。 */
	#ready(mode: ShareMode | undefined): CloudLink {
		const link = this.#link;
		if (link === undefined) throw refusal("shareOffline", "not connected");
		if (link.modes === null || link.modes.length === 0 || (mode !== undefined && !link.modes.includes(mode)))
			throw refusal("shareUnsupported", "the gateway offers no such sharing");
		return link;
	}

	#checkPort(port: number): void {
		if (port === this.#parts.ownPort()) throw refusal("ownPort", "own port", port);
		if (!forwardable(port)) throw refusal("blockedPort", `port ${port} is never forwarded`, port);
	}

	/** 云端肯了就给回答，不肯就换成主人看得懂的话，再对一次账看看现在是什么样子。 */
	async #accepted(response: Response): Promise<unknown> {
		if (response.ok) return answered(response);
		void this.sync();
		return acceptedShare(response);
	}

	#took(forward: ForwardId, share: CloudShare): Share {
		const row = this.#list?.forwards.find((one) => one.forward === forward);
		if (row !== undefined) row.share = share;
		this.#show();
		void this.sync();
		return shareOf(share);
	}

	// ---- 访客 ----

	/** 访客从分享 `share` 来看转发 `forward`，能不能放进来（见文件开头）。端口上没有程序时照放，由转发那边说没启动。 */
	async admits(share: string, forward: string): Promise<boolean> {
		const kept = this.#keptOf(share);
		if (kept === undefined || kept.forward !== forward || !this.stands(share)) return false;
		if (!(await this.#same(kept, false))) return false;
		return this.stands(share);
	}

	/** 分享 `share` 现在还算不算数，只看已经知道的。 */
	stands(share: string): boolean {
		const kept = this.#keptOf(share);
		if (kept === undefined || kept.ended !== null) return false;
		if (!this.#parts.rows.value.some(({ forward, port }) => forward === kept.forward && port === kept.port))
			return false;
		const known = this.#list?.forwards.find(({ share: one }) => one?.id === share)?.share;
		return known == null || (known.state === "live" && known.expires_at * 1000 > this.#now());
	}

	/** 端口后面还是不是分享时的那个程序，不是就停掉分享。`fresh`：重新认，不用刚才认过的。 */
	async #same(kept: Kept, fresh: boolean): Promise<boolean> {
		const { programs } = this.#parts;
		const program = await (fresh ? programs.now(kept.port) : programs.recent(kept.port));
		let same: boolean;
		if (kept.program === null) {
			// 认不出来的，只有一直看着没断过才算。
			same = program.kind !== "none" && this.#witnessed.has(kept.share);
		} else if (program.kind === "none") return true;
		// 本来认得出、这次没认出来：先不放，下次再认，不为一次没认清就停掉分享。
		else if (program.kind === "unknown") return false;
		else same = program.who.every((who) => kept.program!.includes(who));
		if (!same) {
			console.warn(`radius: 端口 ${kept.port} 换了程序，对外分享已停止`);
			this.#witnessed.delete(kept.share);
			// 没连着云端的时候也要记下来。
			await this.#end([kept.share], "changed", BACKGROUND_CONTEXT);
			void this.sync();
		}
		return same;
	}

	/** 开始隔一阵看一次端口上有没有程序；没人看、也没有分享时什么都不做。 */
	look(): void {
		clearTimeout(this.#looks);
		if (this.#over) return;
		void this.#lookOnce().finally(() => {
			clearTimeout(this.#looks);
			if (this.#over) return;
			this.#looks = setTimeout(() => this.look(), LOOK_MS);
			this.#looks.unref();
		});
	}

	async #lookOnce(): Promise<void> {
		const shared = this.#parts.kept.value.shares.filter(({ share }) => this.stands(share));
		for (const kept of shared) await this.#same(kept, true);
		if (!this.#parts.watched()) return;
		const ports = this.#parts.rows.value.map(({ port }) => port).filter(forwardable);
		const seen = await Promise.all(ports.map(async (port) => [port, await listening(port)] as const));
		this.#serving = new Map(seen);
		this.#show();
	}

	// ---- 给界面 ----

	#now(): number {
		return Date.now() + this.#ahead;
	}

	/** 没变的分享还是原来那个对象，跟着看的人就不会白白收到一遍。 */
	#show(): void {
		if (this.#over) return;
		const before = this.#parts.view.value;
		const shares = new Map<string, Share>();
		let next = Number.POSITIVE_INFINITY;
		for (const { forward, share } of this.#list?.forwards ?? []) {
			if (share === null) continue;
			const ended = this.#keptOf(share.id)?.ended;
			let { state }: { state: Share["state"] } = share;
			if (ended === "changed") state = "changed";
			else if (state === "live" && !this.stands(share.id))
				state = share.expires_at * 1000 <= this.#now() ? "expired" : "revoked";
			if (state === "live") next = Math.min(next, share.expires_at * 1000 - this.#now());
			const now = { ...shareOf(share), state };
			const was = before.shares.get(forward);
			shares.set(forward, was !== undefined && sameShare(was, now) ? was : now);
		}
		clearTimeout(this.#expiry);
		if (Number.isFinite(next)) {
			this.#expiry = setTimeout(() => this.#show(), Math.min(Math.max(next, 0) + 50, TIMER_MAX_MS));
			this.#expiry.unref();
		}
		const link = this.#link;
		const state = link === undefined ? undefined : this.#failed ? "failed" : "online";
		const modes = link?.modes ?? NOTHING.modes;
		const same = sameMap(before.shares, shares) && sameMap(before.serving, this.#serving);
		if (same && before.state === state && before.modes === modes) return;
		this.#parts.view.set({ state, modes, shares, serving: this.#serving });
	}
}

export function shareOf({ id, url, mode, state, version, expires_at }: CloudShare): Share {
	return { id, url, mode, state, version, expiresAt: expires_at * 1000 };
}

export function sameShare(a: Share, b: Share): boolean {
	return (
		a.id === b.id &&
		a.url === b.url &&
		a.mode === b.mode &&
		a.state === b.state &&
		a.version === b.version &&
		a.expiresAt === b.expiresAt
	);
}

function sameMap<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
	return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

/** 云端的名单和这里的是不是一样，不看顺序。 */
export function sameList(list: CloudList, wanted: readonly { forward: string; port: number; name: string }[]): boolean {
	if (list.forwards.length !== wanted.length) return false;
	const byId = new Map(list.forwards.map((one) => [one.forward, one]));
	return wanted.every(({ forward, port, name }) => {
		const there = byId.get(forward);
		return there !== undefined && there.port === port && there.name === name;
	});
}

/** 请求既跟着连接结束，也跟着调它的人结束。 */
function both(link: CloudLink, context: Context): CloudLink {
	const signal = context.abortSignal;
	return signal === undefined ? link : { ...link, context: withAbortSignal(signal, link.context) };
}

export function untilOf(until: ShareUntil): { seconds: number } | { expires_at: number } {
	return "seconds" in until ? { seconds: until.seconds } : { expires_at: Math.floor(until.at / 1000) };
}

export function checkPassword(password: string): void {
	const bytes = Buffer.byteLength(password);
	if (bytes < PASSWORD_MIN || bytes > PASSWORD_MAX) throw refusal("sharePassword", "password length");
}

/** 云端说的“不行”，换成哪句话。 */
const REFUSALS: Readonly<Record<string, RefusalKey>> = {
	already_shared: "shareStale",
	stale: "shareStale",
	port_changed: "shareStale",
	not_found: "shareStale",
	sharing_off: "shareUnsupported",
	invalid_password: "sharePassword",
	invalid_expiry: "shareExpiry",
};

type RefusalKey =
	| "shareStale"
	| "shareNotRunning"
	| "shareOffline"
	| "shareUnsupported"
	| "sharePassword"
	| "shareExpiry"
	| "ownPort"
	| "blockedPort"
	| "radiusFailed";

/** 一次“不行”：给主人看 `key` 那句话，日志里是 `details`（从不带密码）。 */
export function refusal(key: RefusalKey, details: string, port = 0) {
	const message: MessageData =
		key === "ownPort" || key === "blockedPort" || key === "shareNotRunning"
			? messages.message(key, port)
			: messages.message(key);
	return invalid("args", `radius: ${details}`, { message });
}

const Refused: Schema<{ error: string }> = open(obj({ error: str() }));

/** 云端说“不行”时的代号；看不懂就没有。 */
function codeOf(body: string): string {
	try {
		const answer: unknown = JSON.parse(body);
		// 刚核对过。
		return checkValue(Refused, answer) === undefined ? (answer as { error: string }).error : "";
	} catch {
		return "";
	}
}

/** 回答里的 JSON；云端说不行就抛出。 */
export async function answered(response: Response): Promise<unknown> {
	if (!response.ok) {
		await response.body?.cancel();
		throw radiusError(messages.message("radiusFailed"), `Radius answered ${response.status}`);
	}
	return response.json();
}

/** 第 `fails` 次失败后等多久：加倍，封顶，再错开一点，免得云端恢复时大家一起来。 */
function backoff(fails: number): number {
	return Math.min(RETRY_MS * 2 ** Math.min(fails - 1, 16), RETRY_MAX_MS) * (0.75 + Math.random() / 2);
}

function wordsOf(error: unknown): string {
	if (isRadiusError(error)) return error.message;
	return error instanceof Error ? error.name : "";
}

export async function acceptedShare(response: Response): Promise<unknown> {
	if (response.ok) return answered(response);
	const code = codeOf(await response.text().catch(() => ""));
	throw refusal(REFUSALS[code] ?? "radiusFailed", `Radius answered ${response.status}`);
}
