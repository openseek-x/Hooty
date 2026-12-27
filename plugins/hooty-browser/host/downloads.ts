import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { invalid, reportError } from "@earendil-works/pi-roam/v1";
import type { DownloadInfo } from "../contract.ts";
import { messages } from "../messages.ts";
import { safeFileName } from "./policy.ts";

const LIMIT = 128 * 1024 * 1024;
const QUOTA = 512 * 1024 * 1024;
const EXECUTABLE =
	/\.(?:exe|msi|cmd|bat|com|ps1|sh|bash|zsh|command|scr|vbs|jar|js|mjs|hta|lnk|url|desktop|apk|dmg|pkg|app|reg|scpt|workflow|webloc|mobileconfig|appimage|cjs|vbe|psm1|wsf|wsh|pif|gadget|msc|msix|appx|sct|xll|chm|dylib|dll|py|pl|rb|fish|ksh|csh|run)[.\s]*$/i;
export const GUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function unavailable() {
	return invalid("args", "browser: no such download", {
		message: messages.message("downloadUnavailable"),
	});
}
function bytes(value: unknown, fallback = 0) {
	return typeof value === "number" && Number.isFinite(value)
		? Math.max(0, Math.floor(value))
		: fallback;
}
function origin(value: unknown) {
	try {
		const site = new URL(String(value)).origin;
		return /^https?:/.test(site) ? site : "";
	} catch {
		return "";
	}
}

// Chromium's allowAndName writes the GUID, never the website's suggested path. The latter is display metadata only.
export class DownloadShelf {
	readonly #directory: string;
	readonly #cancel: (guid: string) => Promise<void>;
	readonly #notify: (session: string, change: "contents" | "progress") => void;
	readonly #items = new Map<string, { session: string; info: DownloadInfo }>();
	readonly #cleanup = new Map<string, { next: number; delay: number }>();
	constructor(
		directory: string,
		cancel: (id: string) => Promise<void>,
		notify: (session: string, change: "contents" | "progress") => void,
	) {
		this.#directory = directory;
		this.#cancel = cancel;
		this.#notify = notify;
	}
	get hasItems() {
		for (const { session } of this.#items.values())
			if (!this.#cleanup.has(session)) return true;
		return false;
	}
	hasOtherSession(session: string) {
		for (const item of this.#items.values())
			if (item.session !== session && !this.#cleanup.has(item.session))
				return true;
		return false;
	}
	list(session: string) {
		return [...this.#items.values()]
			.filter((item) => item.session === session)
			.map((item) => item.info)
			.reverse();
	}
	#item(session: string, id: string) {
		const item = this.#items.get(id);
		if (!item || item.session !== session || !GUID.test(id))
			throw unavailable();
		return item.info;
	}
	event(params: Record<string, unknown>, begin: boolean, session?: string) {
		const id = params.guid;
		if (typeof id !== "string" || !GUID.test(id)) return;
		if (begin) {
			if (this.#items.has(id)) return;
			if (!session || this.#items.size >= 200) {
				void this.#cancel(id).catch(() => {});
				return;
			}
			const filename = safeFileName(
				String(params.suggestedFilename || "download").replace(
					/[\u202a-\u202e\u2066-\u2069]/g,
					"",
				),
			);
			this.#items.set(id, {
				session,
				info: {
					id,
					filename,
					url: origin(params.url),
					state: "inProgress",
					done: false,
					totalBytes: 0,
					receivedBytes: 0,
				},
			});
		}
		const item = this.#items.get(id);
		if (!item || item.info.done) {
			if (params.state === "completed" && item?.info.state !== "completed")
				void rm(join(this.#directory, id), { force: true }).catch(() => {});
			return;
		}
		const previous = item.info;
		const totalBytes = bytes(params.totalBytes, previous.totalBytes);
		const receivedBytes = bytes(params.receivedBytes, previous.receivedBytes);
		const size = Math.max(totalBytes, receivedBytes);
		let reserved = 0;
		for (const { info } of this.#items.values())
			if (info.id !== id && info.state !== "canceled")
				reserved += Math.max(info.totalBytes, info.receivedBytes);
		const blocked =
			EXECUTABLE.test(previous.filename) ||
			size > LIMIT ||
			size + reserved > QUOTA;
		const state =
			blocked || params.state === "canceled"
				? "canceled"
				: params.state === "completed"
					? "completed"
					: "inProgress";
		item.info = {
			...previous,
			totalBytes,
			receivedBytes,
			state,
			done: state !== "inProgress",
			blocked,
		};
		if (blocked) {
			void this.#cancel(id).catch(() => {});
			if (params.state === "completed")
				void rm(join(this.#directory, id), { force: true }).catch(() => {});
		}
		this.#notify(
			item.session,
			begin || item.info.done ? "contents" : "progress",
		);
	}
	// Disk failures belong to this profile, never to the queue that revokes other sessions.
	// The host's clock retries while the profile is live. Shutdown and startup sweep the quarantine.
	retireSession(session: string) {
		if (this.#cleanup.has(session) || !this.list(session).length) return;
		this.#startCleanup(session, 1000);
	}
	retryCleanup(now: number) {
		for (const [session, { next, delay }] of this.#cleanup)
			if (next <= now) this.#startCleanup(session, Math.min(delay * 2, 60_000));
	}
	#startCleanup(session: string, delay: number) {
		this.#cleanup.set(session, { next: Infinity, delay });
		void this.clearSession(session).then(
			() => this.#cleanup.delete(session),
			(error: NodeJS.ErrnoException) => {
				this.#cleanup.set(session, { next: Date.now() + delay, delay });
				if (delay === 1000)
					reportError(
						"browser: retrying download cleanup",
						new Error(error.code ?? "filesystem error"),
					);
			},
		);
	}
	// Retire only the session's copies, even in an account-wide profile. Block
	// readers immediately. Late completions are discarded by event().
	async clearSession(session: string) {
		const results = await Promise.allSettled(
			this.list(session).map(async (info) => {
				const { id, done } = info;
				// Keep the id for a retry if the filesystem rejects a removal.
				this.#items.set(id, {
					session,
					info: { ...info, state: "canceled", done: true },
				});
				if (!done) await this.#cancel(id).catch(() => {});
				await rm(join(this.#directory, id), { force: true });
				await rm(join(this.#directory, `${id}.crdownload`), { force: true });
				this.#items.delete(id);
			}),
		);
		for (const result of results)
			if (result.status === "rejected") throw result.reason;
	}
	async cancel(session: string, id: string) {
		if (this.#item(session, id).done) throw unavailable();
		await this.#cancel(id);
	}
	async remove(session: string, id: string) {
		const info = this.#item(session, id);
		if (!info.done) throw unavailable();
		await rm(join(this.#directory, id), { force: true });
		this.#items.delete(id);
		this.#notify(session, "contents");
	}
	async reader(session: string, id: string) {
		const info = this.#item(session, id);
		if (info.state !== "completed" || info.blocked) throw unavailable();
		const file = await open(
			join(this.#directory, id),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const stat = await file.stat();
			if (
				!stat.isFile() ||
				stat.size > LIMIT ||
				stat.nlink !== 1 ||
				stat.size !== info.receivedBytes ||
				this.#item(session, id) !== info
			)
				throw unavailable();
			return {
				name: info.filename,
				size: stat.size,
				close: () => file.close(),
				read: async (offset: number, length: number) => {
					if (
						this.#item(session, id) !== info ||
						offset < 0 ||
						length < 0 ||
						offset > stat.size
					)
						throw unavailable();
					const data = Buffer.alloc(Math.min(length, stat.size - offset));
					const { bytesRead } = await file.read(data, 0, data.length, offset);
					if (this.#item(session, id) !== info) throw unavailable();
					return data.subarray(0, bytesRead);
				},
			};
		} catch (error) {
			await file.close();
			throw error;
		}
	}
}
