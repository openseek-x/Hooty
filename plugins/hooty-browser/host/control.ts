// Control is exclusive. A task profile is pinned to its creating conversation; a personal tab gets an explicit
// grant for the conversation displayed in the pane. Taking over destroys either grant, including list visibility.
import type { ControlHolder } from "../contract.ts";

export type ControlState = {
	readonly holder: ControlHolder;
	readonly epoch: number;
	readonly agentGranted: boolean;
};

export class ControlArbiter {
	#epoch = 1;
	#granted: string | undefined;
	readonly #taskId: string | undefined;

	constructor(taskId?: string, granted = false) {
		this.#taskId = taskId;
		this.#granted = granted ? taskId : undefined;
	}
	current(): ControlState {
		const agentGranted = this.#granted !== undefined;
		return {
			holder: agentGranted ? "agent" : "user",
			epoch: this.#epoch,
			agentGranted,
		};
	}
	takeControl(): ControlState {
		this.#granted = undefined;
		this.#epoch++;
		return this.current();
	}
	handOff(taskId: string, epoch: number): ControlState | undefined {
		if (
			!taskId ||
			!this.acceptsInput(epoch) ||
			(this.#taskId !== undefined && this.#taskId !== taskId)
		)
			return;
		this.#granted = taskId;
		this.#epoch++;
		return this.current();
	}
	canAgentUse(taskId: string): boolean {
		return this.#granted === taskId;
	}
	acceptsInput(epoch: number): boolean {
		return this.#granted === undefined && epoch === this.#epoch;
	}
}
