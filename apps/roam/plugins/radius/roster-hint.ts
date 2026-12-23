// Hooty：云端说团队里的人变了，roster-sync 就马上重新拉一次，不用等 5 分钟。
// 长连接（remote-link）和名单同步（roster-sync）各跑各的，手里只有登录对象是同一个，就靠它对上。

import { type Context, sleep, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { RadiusAccessValue } from "./contract.server.ts";

/** 有没有说过“变了”，以及正在等的那个怎么叫醒。 */
type Hint = { changed: boolean; wake: () => void };

const hints = new WeakMap<RadiusAccessValue, Hint>();

/** 听到以后先等这么久再拉，这期间又变了几次就合成一次。 */
const SETTLE_MS = 1_000;

function hintOf(access: RadiusAccessValue): Hint {
	const kept = hints.get(access);
	if (kept !== undefined) return kept;
	const made: Hint = { changed: false, wake: () => {} };
	hints.set(access, made);
	return made;
}

/** 云端说这个登录的团队变了。正在拉的时候说的也算，拉完会再拉一次。 */
export function rosterChanged(access: RadiusAccessValue): void {
	const hint = hintOf(access);
	hint.changed = true;
	hint.wake();
}

/** 等 `ms` 毫秒，中途听说变了就早点回来。`context` 停了就抛出。 */
export async function untilRosterDue(access: RadiusAccessValue, ms: number, context: Context): Promise<void> {
	const hint = hintOf(access);
	if (!hint.changed) {
		const woken = new AbortController();
		hint.wake = () => woken.abort();
		try {
			await sleep(ms, withAbortSignal(woken.signal, context));
		} catch (error) {
			if (!woken.signal.aborted || context.abortSignal?.aborted) throw error;
		} finally {
			hint.wake = () => {};
		}
		if (!hint.changed) return;
	}
	await sleep(SETTLE_MS, context);
	hint.changed = false;
}
