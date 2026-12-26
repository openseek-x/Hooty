// Address, private-network and profile-name rules for the browser host.
// Pure functions, so they can be tested without Chromium.

import { createHash } from "node:crypto";

/** The URL a person's address bar input names: HTTP(S), a bare host, or `about:blank`. */
export function normalizeAddress(input: string): string | undefined {
	const trimmed = input.trim();
	if (trimmed === "" || trimmed === "about:blank")
		return trimmed === "" ? undefined : "about:blank";
	if (
		/^[a-z][a-z0-9+.-]*:/i.test(trimmed) &&
		!/^[^/:]+:\d+(?:[/?#]|$)/.test(trimmed)
	)
		return normalizeHttpUrl(trimmed);
	try {
		const parsed = new URL(`https://${trimmed}`);
		if (isPrivateHost(parsed.hostname)) parsed.protocol = "http:";
		return normalizeHttpUrl(parsed.href);
	} catch {
		return undefined;
	}
}

/** An HTTP(S) URL as the browser stores it, or `undefined` for any other scheme or malformed text. */
export function normalizeHttpUrl(input: string): string | undefined {
	const trimmed = input.trim();
	if (trimmed === "") return undefined;
	try {
		const parsed = new URL(trimmed);
		if (
			parsed.username ||
			parsed.password ||
			(parsed.protocol !== "http:" && parsed.protocol !== "https:")
		)
			return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

/** Whether `hostname` names this machine, the local network or a cloud metadata service. */
export function isPrivateHost(hostname: string): boolean {
	const host = hostname
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "");
	if (
		host === "" ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local")
	)
		return true;
	if (
		host === "metadata" ||
		host === "metadata.google.internal" ||
		host === "instance-data"
	)
		return true;
	if (host.endsWith(".internal")) return true;
	if (host === "0.0.0.0" || host === "::" || host === "::1") return true;
	if (host.includes(":"))
		return !/^[23][a-f0-9]{3}:/i.test(host) || /^2002:|^2001:0*:/i.test(host);
	if (/^(0|127|22[4-9]|2[3-5]\d)\./.test(host)) return true;
	if (
		/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
		/^198\.1[89]\./.test(host)
	)
		return true;
	if (/^10\./.test(host)) return true;
	if (/^192\.168\./.test(host)) return true;
	if (/^169\.254\./.test(host)) return true;
	const v4 = /^172\.(\d{1,3})\./.exec(host);
	if (v4 !== null) {
		const second = Number(v4[1]);
		if (second >= 16 && second <= 31) return true;
	}
	return false;
}

/** Whether an agent's task profile must not reach `url`. */
export function isBlockedForTask(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return true;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
	return isPrivateHost(parsed.hostname);
}

/** URL patterns for CDP's `Network.setBlockedURLs`, covering local and private destinations for task profiles. */
export const PRIVATE_BLOCK_PATTERNS: readonly string[] = [
	"http://localhost:*",
	"https://localhost:*",
	"ws://localhost:*",
	"wss://localhost:*",
	"http://127.0.0.1:*",
	"https://127.0.0.1:*",
	"http://[::1]:*",
	"https://[::1]:*",
	"http://10.*",
	"https://10.*",
	"http://192.168.*",
	"https://192.168.*",
	"http://169.254.*",
	"https://169.254.*",
	"http://0.0.0.0:*",
	"http://metadata.google.internal/*",
	"http://metadata/*",
	"http://instance-data/*",
	...Array.from({ length: 16 }, (_, index) => `http://172.${16 + index}.*`),
	...Array.from({ length: 16 }, (_, index) => `https://172.${16 + index}.*`),
];

/** A profile id's directory name: readable prefix plus a short digest so two ids never collide. */
export function profileDirName(profileId: string): string {
	const readable =
		profileId
			.replace(/[^A-Za-z0-9._-]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 48) || "profile";
	const digest = createHash("sha256")
		.update(profileId)
		.digest("hex")
		.slice(0, 12);
	return `${readable}-${digest}`;
}

/** The personal environment of `ownerId` on this machine. */
export function personalProfileId(ownerId: string): string {
	return `personal:${ownerId}:this-device`;
}

/** The temporary environment of one agent task. */
export function taskProfileId(taskId: string): string {
	return `task:${taskId}`;
}

/** A safe file name for a downloaded or uploaded file. */
export function safeFileName(name: string): string {
	const cleaned = name
		.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")
		.trim()
		.replace(/^\.+/, "")
		.trim();
	if (!cleaned) return "file";
	// Keep the final extension visible to both the file-type check and the person saving the file.
	// Count UTF-8 bytes, not UTF-16 units: truncating a long Unicode name must not split a surrogate pair.
	if (Buffer.byteLength(cleaned) <= 180) return cleaned;
	const extension = /(\.[a-z0-9]{1,16})[. ]*$/i.exec(cleaned)?.[1] ?? "";
	const room = 180 - Buffer.byteLength(extension);
	let stem = "";
	let used = 0;
	for (const char of cleaned) {
		used += Buffer.byteLength(char);
		if (used > room) break;
		stem += char;
	}
	return stem + extension;
}
