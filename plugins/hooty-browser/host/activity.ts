import type { ActInput, ActResult, Rect } from "../contract.ts";

export type StepKind =
	| ActInput["kind"]
	| "read"
	| "screenshot"
	| "release"
	| "grant"
	| "open";
export type StepState = ActResult["status"] | "working" | "failed" | "done";
export type Step = { id: number; kind: StepKind; state: StepState; at: number };
export type Target = {
	id: number;
	rect: Rect;
	epoch: number;
	rev: number;
	width: number;
	height: number;
	at: number;
};
export type ActivityUpdate = {
	type: "activity";
	steps: Step[];
	target?: Target;
};

// Memory only, per tab. Never record ref, URLs, labels, input, keystrokes, screenshots or tool output.
// The full history isn't a tab property: only local viewers, never tools or remote devices, receive it.
export class Activity {
	#id = 0;
	#steps: Step[] = [];
	#target?: Target;
	readonly #send: (update: ActivityUpdate) => void;
	constructor(send: (update: ActivityUpdate) => void) {
		this.#send = send;
	}
	snapshot(): ActivityUpdate {
		return {
			type: "activity",
			steps: this.#steps,
			...(this.#target ? { target: this.#target } : {}),
		};
	}
	#emit() {
		this.#send(this.snapshot());
	}
	reset() {
		this.#steps = [];
		this.#target = undefined;
		this.#emit();
	}
	begin(kind: StepKind, state: StepState = "working") {
		const id = ++this.#id;
		this.#target = undefined;
		this.#steps = [
			...this.#steps.slice(-11),
			{ id, kind, state, at: Date.now() },
		];
		this.#emit();
		return id;
	}
	point(
		id: number,
		rect: Rect | undefined,
		epoch: number,
		rev: number,
		view: { width: number; height: number },
	) {
		if (this.#steps.at(-1)?.id !== id) return;
		this.#target = undefined;
		if (!rect) return;
		const { width, height } = view;
		const x = Math.max(0, Math.round(rect.x)),
			y = Math.max(0, Math.round(rect.y));
		const w = Math.min(width, Math.round(rect.x + rect.width)) - x,
			h = Math.min(height, Math.round(rect.y + rect.height)) - y;
		if (!(w > 0 && h > 0)) return;
		this.#target = {
			id,
			rect: { x, y, width: w, height: h },
			epoch,
			rev,
			width,
			height,
			at: Date.now(),
		};
		this.#emit();
	}
	finish(id: number, state: StepState) {
		if (!this.#steps.some((s) => s.id === id && s.state === "working")) return;
		this.#steps = this.#steps.map((s) => (s.id === id ? { ...s, state } : s));
		if (this.#target?.id === id && state !== "settled" && state !== "accepted")
			this.#target = undefined;
		this.#emit();
	}
	release() {
		this.#steps = this.#steps.map((s) =>
			s.state === "working" ? { ...s, state: "unknown" } : s,
		);
		this.begin("release", "done");
	}
}
