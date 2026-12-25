// macOS 应用注入到页面里的宿主桥（apps/roam-mac/PiKit/Sources/Page/HootyBridge.swift）：
// 应用里有版本号和检查更新的入口，浏览器里没有。读不到有效对象时当作没有。
export type HootyHost = {
	readonly version: string;
	checkForUpdates(): void;
};

export function hootyHost(): HootyHost | undefined {
	const host: unknown = (globalThis as { hootyHost?: unknown }).hootyHost;
	if (typeof host !== "object" || host === null) return undefined;
	const { version, checkForUpdates } = host as Partial<HootyHost>;
	if (typeof version !== "string" || version === "" || typeof checkForUpdates !== "function") return undefined;
	return host as HootyHost;
}
