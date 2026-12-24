// What the agents' port forward tools tell the model about forwards, in English.

import type { Forward, MachineForwards, Opened } from "./contract.ts";

/** `forward` in one line. */
export function forwardText(forward: Forward): string {
	const name = forward.name === "" ? "" : ` (${forward.name})`;
	const url = forward.url ?? "address not known yet";
	const open = forward.public ? `; public: ${forward.publicUrl ?? "address not known yet"}` : sharedText(forward);
	const serving = forward.serving === false ? "; nothing is listening there now" : "";
	return `Port ${forward.port}${name}: ${url}${open}${serving}; ${openedText(forward.opened)}.`;
}

/** Hooty：对外分享得怎样。 */
function sharedText({ share }: Forward): string {
	if (share?.state !== "live") return "; private to the owner";
	const who = share.mode === "password" ? "people with its link and password" : "anyone with its link";
	return `; the owner shares it with ${who} until ${new Date(share.expiresAt).toISOString()}`;
}

/** A machine's forwards, a line each, after whether it can forward now. */
export function forwardsText(machine: MachineForwards): string {
	const lines = machine.forwards.map(forwardText);
	const status =
		machine.status.kind === "ready"
			? "The machine can forward ports."
			: machine.status.kind === "none"
				? "The machine can't forward ports."
				: `The machine can't forward ports now: ${machine.status.problem.details}.`;
	return [status, ...(lines.length === 0 ? ["No ports forwarded."] : lines)].join("\n");
}

/** How a forward was opened, for the model. */
function openedText(opened: Opened | null): string {
	if (opened === null) return "not opened by this Pi";
	return opened.kind === "person" ? "opened by a person" : `opened by the agents of session ${opened.session}`;
}
