// This device's forward carrier (`ForwardCarriers`, `/v1/server/ports`), on this Pi's host link to Radius's relay. It
// forwards only while the Pi is signed in to Radius and remote access is on; otherwise its forwards are still listed and
// closed, but none opens. A forward's addresses are unknown until a link that named them connected. Pi Roam's own port
// is never forwarded.
// Hooty：也不开敏感端口。这里没有一直公开的开关，对外只能开限时分享（`forward-cloud.ts`）。

import { invalid, type Reference, type Watchable } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Forward, MachineForwards } from "@earendil-works/pi-roam/v1/ports";
import type { ForwardCarrier } from "@earendil-works/pi-roam/v1/server/ports";
import { type DeviceForwardsStore, noForward, type StoredForward } from "./device-forwards.ts";
import { type CloudView, type ForwardCloud, refusal } from "./forward-cloud.ts";
import { forwardable, type PortPrograms } from "./forward-ports.ts";
import { messages } from "./messages.ts";
import { originFor, type RemoteOrigins } from "./relay-origins.ts";

/** What the carrier works with: the forwards as the ports plugin sees them, the store, the shares, Pi Roam's port. */
export type DeviceParts = {
	readonly forwards: Watchable<MachineForwards>;
	readonly store: Reference<typeof DeviceForwardsStore>;
	readonly cloud: Pick<ForwardCloud, "open" | "change" | "stop">;
	readonly programs: Pick<PortPrograms, "now">;
	/** Pi Roam's own port, once it listens. */
	port(): number | undefined;
	/** Stored forward `row` as everyone sees it now. */
	shown(row: StoredForward): Forward;
	/** Someone started following the forwards; what it answers is called once they stopped. */
	followed(): () => void;
};

/** This device's carrier over `parts`. */
export function deviceCarrier(parts: DeviceParts): ForwardCarrier {
	const { forwards, store, cloud, programs } = parts;
	return {
		kind: ThisDevice.name,
		follow: async (_machine, observer, context) => {
			// Ended with the follow's context, or by its detach.
			const watch = await forwards.watch(context);
			const left = parts.followed();
			void watch.closed.then(left);
			watch.start(async (call, ctx) => observer.advance(call, ctx));
			return { value: watch.value, detach: () => void watch.stop() };
		},
		read: async () => forwards.value,
		open: async (_machine, { port, opened, name, public: open }, context) => {
			const { status } = forwards.value;
			if (status.kind === "unavailable") {
				throw invalid("args", `radius: this device can't forward ports now: ${status.problem.details}`, {
					message: status.problem.message,
				});
			}
			if (open === true) throw noPublic();
			if (port === parts.port())
				throw refusal("ownPort", `port ${port} is this Pi's own and is never forwarded`, port);
			if (!forwardable(port)) throw refusal("blockedPort", `port ${port} is never forwarded`, port);
			const program = await programs.now(port);
			if (program.kind === "known" && program.pids.includes(process.pid))
				throw refusal("ownPort", `port ${port} is this Pi's own and is never forwarded`, port);
			return parts.shown(await store.open({ port, opened, ...(name === undefined ? {} : { name }) }, context));
		},
		setPublic: async (_machine, { forward, public: open }) => {
			if (open) throw noPublic();
			const found = forwards.value.forwards.find((row) => row.forward === forward);
			if (found === undefined) throw noForward(forward);
			return found;
		},
		close: async (_machine, forward, context) => {
			await store.close({ forward }, context);
		},
		shares: {
			open: (request, context) => cloud.open(request, context),
			change: (request, context) => cloud.change(request, context),
			stop: ({ share }, context) => cloud.stop(share, context),
		},
	};
}

/** Stored forward `row` as everyone sees it, its address made from `origins`, its share and program from `view`. */
export function forwardOf(row: StoredForward, origins: RemoteOrigins, view: CloudView): Forward {
	const share = view.shares.get(row.forward);
	const serving = view.serving.get(row.port);
	return {
		...row,
		// Hooty：上游留下的“公开”不算数，也不会自己变成分享。
		public: false,
		url: originFor(origins.forward, row.forward),
		publicUrl: null,
		...(share === undefined ? {} : { share }),
		...(serving === undefined ? {} : { serving }),
	};
}

/** Hooty：这台电脑上没有一直公开的端口。 */
export function noPublic() {
	return invalid("args", "radius: a port of this device is never public: the owner shares it for a time instead", {
		message: messages.message("noPublic"),
	});
}
