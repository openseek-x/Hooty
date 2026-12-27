import type { Intent } from "../contract.ts";
import type { Authorize, Permission } from "./access.ts";
import { beforeInspectionIssue } from "./interrupt.ts";
import type { SurfacePort } from "./surface.ts";
import type { endpoint } from "./surface-pipe.ts";

// Private service boundary: neither names nor the stable identity digest can
// be used as an app token. Only the signed native peer resolves identities.
export interface Lookup {
	intent: Intent;
	query?: string;
}
export interface Bookmark extends Lookup {
	identity: string;
}
export interface Enrollment {
	key: Bookmark;
	name: string;
	verify(): void;
	authorize: Authorize;
}
export type Matches =
	| { status: "listed"; entries: Enrollment[] }
	| {
			status:
				| "not_found"
				| "ambiguous"
				| "locked"
				| "outOfScope"
				| "host_unavailable"
				| "stopped"
				| "intent_required"
				| "invalid_text";
	  };
export interface Directory {
	// No discovery, launch, AX query or system prompt. This only checks
	// whether the original signed host is still connected.
	online?(): Promise<boolean>;
	lookup(request: Lookup, signal: AbortSignal): Promise<Matches>;
	dispose(): void;
}
type Pipe = ReturnType<typeof endpoint>;
export interface Transport {
	readonly inventoryOnly?: boolean;
	ready?(): Promise<void>;
	open(): Promise<Pipe>;
	verify(): void;
	dispose(): void;
}
export const digest = (x: unknown): x is string =>
	typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const name = (x: unknown): x is string =>
	typeof x === "string" &&
	x.isWellFormed() &&
	x.trim() === x &&
	Buffer.byteLength(x) <= 80 &&
	/\p{L}/u.test(x) &&
	/^[\p{L}\p{M}\p{N} _+-]+$/u.test(x);
type Member = { name: string; identity: string };
function statusOnly(x: unknown): string | undefined {
	return !!x &&
		typeof x === "object" &&
		"status" in x &&
		typeof x.status === "string" &&
		Object.keys(x).length === 1
		? x.status
		: undefined;
}
function members(raw: unknown): Member[] | undefined {
	if (
		!raw ||
		typeof raw !== "object" ||
		!("entries" in raw) ||
		!("status" in raw) ||
		raw.status !== "catalog" ||
		Object.keys(raw).length !== 2 ||
		!Array.isArray(raw.entries) ||
		raw.entries.length > 8
	)
		return;
	const names = new Set<string>(),
		ids = new Set<string>();
	for (const entry of raw.entries) {
		if (
			!entry ||
			typeof entry !== "object" ||
			Object.keys(entry).length !== 2 ||
			!name(entry.name) ||
			!digest(entry.identity)
		)
			return;
		const key = entry.name.normalize("NFKC").toLowerCase();
		if (names.has(key) || ids.has(entry.identity)) return;
		names.add(key);
		ids.add(entry.identity);
	}
	return raw.entries;
}
function surface(
	pipe: Pipe,
	slot: string,
	inventoryOnly: boolean,
): SurfacePort {
	let ready = false;
	return {
		inventoryOnly,
		get closed() {
			return pipe.closed;
		},
		close: pipe.close,
		async send(command) {
			if (inventoryOnly) {
				if (ready || command.op !== "windows")
					throw Error("one inventory only");
				ready = true;
				try {
					return await pipe.send({ op: "inspect", slot });
				} finally {
					pipe.close();
				}
			}
			if (!ready) {
				if (command.op !== "windows") throw Error("open first");
				const hello = statusOnly(await pipe.send({ op: "connect", slot }));
				if (hello !== "connected") {
					if (
						hello &&
						[
							"missingSystemPermission",
							"permissionRevoked",
							"instanceUnavailable",
							"windowsUnavailable",
							"foreground",
							"busy",
							"outOfScope",
						].includes(hello)
					)
						return { status: hello };
					throw Error("uncertain connection");
				}
				ready = true;
				// Launch/attach was acknowledged. A typed list refusal now
				// means an inaccessible interface, not an uncertain launch.
				const list = await pipe.send(command);
				switch (statusOnly(list)) {
					case "unsupported":
						return { status: "windowBlocked" };
					case "unavailable":
					case "stale":
						return { status: "windowsUnavailable" };
					default:
						return list;
				}
			}
			return pipe.send(command);
		},
	};
}
export function directory(source: Transport, owner: () => string): Directory {
	const authorize =
		(key: Bookmark, principal: string): Authorize =>
		async (title, reason, signal): Promise<Permission> => {
			if (signal.aborted || principal !== owner())
				return { status: "outOfScope" };
			const pipe = await source.open();
			let bound = false;
			signal.addEventListener("abort", pipe.close, { once: true });
			try {
				if (signal.aborted) return { status: "expired" };
				// Resolve the one selected identity again in the new, private
				// connection. A replaced binary never inherits the old offer.
				const fresh = members(
					await pipe.send({
						op: "discover",
						intent: key.intent,
						query: title,
						owner: principal,
					}),
				);
				if (
					fresh?.length !== 1 ||
					fresh[0].identity !== key.identity ||
					fresh[0].name !== title ||
					owner() !== principal
				)
					return { status: "catalog_changed" };
				if (signal.aborted) return { status: "expired" };
				const result = statusOnly(
					await pipe.send({ op: "authorize", slot: key.identity, reason }),
				);
				if (signal.aborted || principal !== owner())
					return { status: "expired" };
				if (
					source.inventoryOnly === true &&
					result &&
					beforeInspectionIssue(result)
				)
					return { status: result };
				switch (result) {
					case "granted":
						bound = true;
						return {
							status: "granted",
							port: surface(pipe, key.identity, source.inventoryOnly === true),
						};
					case "panelNotVisible":
						return { status: "panel_not_visible" };
					case "missingSystemPermission":
						return { status: "missing_system_permission" };
					case "permissionRevoked":
					case "locked":
					case "outOfScope":
					case "expired":
					case "declined":
						return { status: result };
					default:
						return { status: "permission_unavailable" };
				}
			} finally {
				signal.removeEventListener("abort", pipe.close);
				if (!bound) pipe.close();
			}
		};
	return {
		dispose: () => source.dispose(),
		async online() {
			try {
				await source.ready?.();
				source.verify();
				return digest(owner());
			} catch {
				return false;
			}
		},
		async lookup({ intent, query }, signal) {
			if (
				![
					"text",
					"richText",
					"spreadsheet",
					"presentation",
					"image",
					"pdf",
					"named",
				].includes(intent) ||
				(intent === "named" && !query)
			)
				return { status: "intent_required" };
			if (query !== undefined && !name(query))
				return { status: "invalid_text" };
			const principal = owner();
			if (!digest(principal)) return { status: "outOfScope" };
			const pipe = await source.open();
			signal.addEventListener("abort", pipe.close, { once: true });
			try {
				if (signal.aborted) return { status: "stopped" };
				const raw = await pipe.send({
					op: "discover",
					intent,
					query,
					owner: principal,
				});
				if (signal.aborted || owner() !== principal)
					return { status: "stopped" };
				const status = statusOnly(raw);
				if (
					status === "ambiguous" ||
					status === "outOfScope" ||
					status === "locked"
				)
					return { status };
				const found = members(raw);
				if (
					!found ||
					(query &&
						found.some(
							(x) =>
								x.name.normalize("NFKC").toLowerCase() !==
								query.normalize("NFKC").toLowerCase(),
						))
				)
					return { status: "outOfScope" };
				if (!found.length) return { status: "not_found" };
				return {
					status: "listed",
					entries: found.map(({ identity, name }) => {
						const key = { intent, query: name, identity };
						return {
							key,
							name,
							verify() {
								if (principal !== owner()) throw Error("owner changed");
								source.verify();
							},
							authorize: authorize(key, principal),
						};
					}),
				};
			} finally {
				signal.removeEventListener("abort", pipe.close);
				pipe.close();
			}
		},
	};
}
