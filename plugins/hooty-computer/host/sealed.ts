import type { Authorize, Permission } from "./access.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Desk } from "./desk.ts";
import { endpoint } from "./surface-pipe.ts";
import type { SurfacePort } from "./surface.ts";

// Called by the private service's startup only. Selecting a sealed app does not
// grant access to it. The model only sees a different, runtime-generated token.
const identities = {
	native: "local.hooty.NativePilot",
	access: "local.hooty.AccessPilot",
	consent: "local.hooty.ConsentPilot",
} as const;
export type NativeProfile = keyof typeof identities;
export function signedInventory(
	bundle: string,
	profile: NativeProfile = "native",
) {
	if (!Object.hasOwn(identities, profile)) throw Error("unknown host profile");
	const access = profile !== "native";
	// Pin this test installation for the lifetime of the registry, including
	// the table in Info.plist. A new signature needs fresh enrollment/grants.
	// This is consistency checking, not a production distribution trust root.
	const report = spawnSync("/usr/bin/codesign", ["-dvvv", bundle], {
		encoding: "utf8",
	});
	const digest = report.stderr?.match(/^CDHash=([0-9a-f]{40})$/m)?.[1];
	if (report.status !== 0 || !digest) throw Error("invalid pilot identity");
	const verify = () =>
		execFileSync(
			"/usr/bin/codesign",
			[
				"--verify",
				"--strict",
				"--deep",
				`-R=identifier "${identities[profile]}" and cdhash H"${digest}"`,
				bundle,
			],
			{ stdio: "pipe" },
		);
	verify();
	const info = join(bundle, "Contents/Info.plist");
	const version = execFileSync(
		"/usr/bin/plutil",
		["-extract", "CFBundleShortVersionString", "raw", "-o", "-", info],
		{ encoding: "utf8" },
	).trim();
	const expected = { native: "0.4.0", access: "0.5.0", consent: "0.5.1" }[
		profile
	];
	if (version !== expected) throw Error("unexpected signed host version");
	const entries = JSON.parse(
		execFileSync(
			"/usr/bin/plutil",
			["-extract", "NativeTargets", "json", "-o", "-", info],
			{ encoding: "utf8" },
		),
	) as { name: string; slot: string; hash: string }[];
	if (
		!Array.isArray(entries) ||
		!entries.length ||
		entries.length > 16 ||
		new Set(entries.map((e) => e.slot)).size !== entries.length ||
		entries.some(
			(e) =>
				typeof e.name !== "string" ||
				!e.name ||
				e.name.length > 80 ||
				!/^([0-9A-F]{8})-([0-9A-F]{4}-){3}[0-9A-F]{12}$/.test(e.slot) ||
				!/^[0-9a-f]{40}$/.test(e.hash),
		)
	)
		throw Error("invalid sealed catalog");
	verify();
	for (const entry of entries) Object.freeze(entry);
	Object.freeze(entries);
	function relay() {
		verify();
		return endpoint(join(bundle, "Contents/MacOS/ComputerBridge"), ["--relay"]);
	}
	// Connect lazily: only a permitted, explicit open may cause a launch.
	function open(slot: string, pipe = relay()): SurfacePort {
		let ready = false;
		return {
			get closed() {
				return pipe.closed;
			},
			close: pipe.close,
			async send(command) {
				if (!ready) {
					if (command.op !== "windows") throw Error("open first");
					const hello = await pipe.send({ op: "connect", slot });
					if (
						!hello ||
						typeof hello !== "object" ||
						Object.keys(hello).length !== 1 ||
						!("status" in hello)
					)
						throw Error("invalid handshake");
					if (hello.status !== "connected") {
						if (
							hello.status === "missingSystemPermission" ||
							hello.status === "busy" ||
							hello.status === "outOfScope"
						)
							return hello;
						throw Error("open unverified");
					}
					ready = true;
				}
				return pipe.send(command);
			},
		};
	}
	// Keep the same authenticated process and slot between the OS/native
	// decision and connect. An unbound second relay cannot consume consent.
	function authorize(slot: string): Authorize {
		return async (_name, reason, signal): Promise<Permission> => {
			if (signal.aborted) return { status: "expired" };
			const pipe = relay();
			let bound = false;
			signal.addEventListener("abort", pipe.close, { once: true });
			try {
				const result = await pipe.send({ op: "authorize", slot, reason });
				if (
					!result ||
					typeof result !== "object" ||
					!("status" in result) ||
					Object.keys(result).length !== 1 ||
					signal.aborted
				)
					return { status: "permission_unavailable" };
				switch (result.status) {
					case "granted":
						bound = true;
						return { status: "granted", port: open(slot, pipe) };
					case "panelNotVisible":
						return { status: "panel_not_visible" };
					case "missingSystemPermission":
						return { status: "missing_system_permission" };
					case "locked":
					case "outOfScope":
					case "expired":
					case "declined":
						return { status: result.status };
					default:
						return { status: "permission_unavailable" };
				}
			} finally {
				signal.removeEventListener("abort", pipe.close);
				if (!bound) pipe.close();
			}
		};
	}
	return {
		entries,
		version,
		relay,
		register(desk: Desk, regressionOnly?: Authorize) {
			if (access && regressionOnly)
				throw Error("native permission is mandatory");
			return entries.map(({ name, slot, hash }) => ({
				name,
				app: desk.registerNative(
					name,
					() => {
						if (access) throw Error("native consent channel expired");
						return open(slot);
					},
					() => {
						verify();
						execFileSync(
							"/usr/bin/codesign",
							[
								"--verify",
								"--strict",
								"--deep",
								`-R=cdhash H"${hash}"`,
								join(bundle, "..", "Targets", slot + ".app"),
							],
							{ stdio: "pipe" },
						);
					},
					access ? authorize(slot) : regressionOnly,
				),
			}));
		},
	};
}
