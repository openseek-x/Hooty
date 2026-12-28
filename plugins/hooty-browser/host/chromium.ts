// Finding and launching Chromium for one browser profile.
// One Chromium process per profile is the isolation boundary between personal, named and task environments.

import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { embeddedPath, verifyEmbedded } from "./bundled.ts";
import { embeddedVersion } from "./embedded.ts";
import { supervise } from "./supervisor.ts";

export { stopChromium } from "./supervisor.ts";

import type { ProfileChannel } from "./cdp.ts";
import { taskNetwork } from "./task-network.ts";

/** A running Chromium and its CDP connection. */
export type ChromiumRuntime = {
	readonly process: ChildProcess;
	readonly cdp: ProfileChannel;
	readonly version: string;
};

/** Desktop builds are bound to one runtime. Only source builds look for an external Chromium. */
export function findChromium(): string | undefined {
	if (embeddedVersion !== undefined) return embeddedPath(process.execPath);
	const configured =
		process.env.HOOTY_CHROMIUM_BIN ??
		process.env.CHROMIUM_BIN ??
		process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
	if (configured !== undefined && existsSync(configured)) return configured;
	for (const candidate of candidates()) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

function candidates(): string[] {
	const home = homedir();
	const found: string[] = [];
	const cache = join(home, "Library", "Caches", "ms-playwright");
	if (existsSync(cache)) {
		for (const entry of readdirSync(cache, { withFileTypes: true })) {
			if (!entry.isDirectory() || !entry.name.startsWith("chromium-")) continue;
			for (const arch of ["chrome-mac-arm64", "chrome-mac-x64", "chrome-mac"]) {
				const folder = join(cache, entry.name, arch);
				if (!existsSync(folder)) continue;
				for (const app of readdirSync(folder, { withFileTypes: true })) {
					if (!app.isDirectory() || !app.name.endsWith(".app")) continue;
					const macos = join(folder, app.name, "Contents", "MacOS");
					if (!existsSync(macos)) continue;
					for (const binary of readdirSync(macos))
						found.push(join(macos, binary));
				}
			}
		}
	}
	if (process.platform === "darwin") {
		found.push(
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		);
	} else if (process.platform === "win32") {
		found.push(
			"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
			"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
			"C:\\Program Files\\Chromium\\Application\\chrome.exe",
		);
	} else {
		found.push(
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
			"/usr/bin/google-chrome",
			"/usr/bin/google-chrome-stable",
			"/snap/bin/chromium",
		);
	}
	return found;
}

// macOS 上的 Chromium 读写 Cookie 时会访问登录钥匙串。开发/测试环境的 HOME 常指向没有登录
// 钥匙串的目录（如 ~/.hooty-dev），外部 Chrome for Testing 也可能触发钥匙串弹窗，系统会报
// “找不到保存的钥匙串”。这些场景改用内存钥匙串；正式打包版仍使用系统钥匙串保留已有登录态。
function mockKeychain(): boolean {
	if (process.platform !== "darwin") return false;
	if (embeddedVersion === undefined) return true;
	const home = process.env.HOME ?? homedir();
	return !existsSync(join(home, "Library", "Keychains", "login.keychain-db"));
}

/** Launches one Chromium profile and connects its browser-level CDP endpoint. */
export async function launchChromium(options: {
	readonly executable: string;
	readonly userDataDir: string;
	readonly downloadsDir: string;
	readonly headless?: boolean;
	readonly task?: boolean;
}): Promise<ChromiumRuntime> {
	await mkdir(options.userDataDir, { recursive: true, mode: 0o700 });
	await mkdir(options.downloadsDir, { recursive: true, mode: 0o700 });
	if (embeddedVersion !== undefined) {
		if (options.executable !== embeddedPath(process.execPath))
			throw Error("browser: wrong runtime");
		await verifyEmbedded(options.executable);
	}
	const headless =
		embeddedVersion !== undefined ||
		(options.headless ?? process.env.HOOTY_BROWSER_HEADLESS !== "0");
	const network = options.task ? await taskNetwork() : undefined;
	const args = [
		"--remote-debugging-pipe",
		...(network
			? [
					`--proxy-server=socks5://127.0.0.1:${network.port}`,
					"--proxy-bypass-list=<-loopback>",
					"--disable-quic",
					"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
					"--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
				]
			: []),
		`--user-data-dir=${options.userDataDir}`,
		"--no-first-run",
		"--mute-audio",
		"--no-default-browser-check",
		"--disable-background-networking",
		"--disable-component-update",
		"--disable-sync",
		"--disable-extensions",
		"--disable-default-apps",
		"--metrics-recording-only",
		...(mockKeychain()
			? ["--use-mock-keychain", "--password-store=basic"]
			: []),
		"--force-device-scale-factor=1",
		"--window-size=1280,800",
		...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
		...(headless ? ["--headless=new"] : []),
		"about:blank",
	];
	try {
		return await supervise(
			options.executable,
			args,
			headless,
			options.downloadsDir,
			options.userDataDir,
			() => network?.close(),
		);
	} catch (error) {
		network?.close();
		throw error;
	}
}
