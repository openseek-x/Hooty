// “做完时通知我”这个开关，和真正把通知发出去。开关跟着浏览器走：每个浏览器都要单独允许一次。

import { useSyncExternalStore } from "react";

/**
 * `ask`：还没决定，可以问一句；`off`：说过不用；`on`：开着；`blocked`：浏览器拦了；`none`：这里发不了通知
 * （Mac 应用、手机浏览器、没有加密的地址）。
 */
export type NotifyState = "ask" | "off" | "on" | "blocked" | "none";

const STORAGE = "hooty.notify";
const listeners = new Set<() => void>();
/** 发过一次才知道发不了的：安卓的浏览器有 `Notification`，但不让网页直接用。 */
let refused = false;

function read(): NotifyState {
	if (refused || typeof Notification === "undefined" || !window.isSecureContext) return "none";
	if (Notification.permission === "denied") return "blocked";
	const kept = stored();
	if (kept === "off") return "off";
	return kept === "on" && Notification.permission === "granted" ? "on" : "ask";
}

function stored(): string | null {
	try {
		return localStorage.getItem(STORAGE);
	} catch {
		return null;
	}
}

function keep(value: "on" | "off"): void {
	try {
		localStorage.setItem(STORAGE, value);
	} catch {
		// 存不了就只管这一次打开的页面。
	}
	changed();
}

function changed(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	window.addEventListener("storage", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", listener);
	};
}

export function useNotifyState(): NotifyState {
	return useSyncExternalStore(subscribe, read);
}

/** 打开：向浏览器要权限，要到了马上发一条试试，好让人知道电脑上收得到。要在点按里调用。 */
export async function turnOn(trial: { readonly title: string; readonly body: string }): Promise<void> {
	const permission = await Notification.requestPermission();
	if (permission === "granted") {
		keep("on");
		send({ ...trial, tag: "hooty-trial" });
	} else changed();
}

export function turnOff(): void {
	keep("off");
}

/** 发一条。同一个 `tag` 的只留一条，开着几个标签页也不会重复。 */
export function send({
	title,
	body,
	tag,
	onOpen,
}: {
	readonly title: string;
	readonly body: string;
	readonly tag: string;
	readonly onOpen?: () => void;
}): void {
	try {
		const note = new Notification(title, { body, tag });
		note.onclick = () => {
			window.focus();
			onOpen?.();
			note.close();
		};
	} catch {
		refused = true;
		changed();
	}
}
