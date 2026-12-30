import { randomUUID } from "node:crypto";
import { forbidden } from "@earendil-works/pi-roam/v1";

// One generation per Durable run, not per tool call. The worker owns the UUID, not the model. A new generation
// cannot inherit an older generation's tabs, even if the worker vanished without reporting onRunEnd.
export type Run = {
	session: string;
	taskId: string;
	worker: string;
	run: string;
	profile: string;
	person?: string;
	expires: number;
};
export const GRANT_MS = 15 * 60_000;
export class Runs {
	readonly #active = new Map<string, Run>();
	readonly #end: (run: Run) => void;
	constructor(end: (run: Run) => void) {
		this.#end = end;
	}
	current(session: string, taskId: string) {
		return this.#active.get(`${session}:${taskId}`);
	}
	begin(
		session: string,
		taskId: string,
		worker: string,
		run: string,
		person?: string,
	) {
		const previous = this.current(session, taskId);
		if (previous) {
			if (previous.worker === worker && previous.run === run) return;
			this.finish(previous);
		}
		this.#active.set(`${session}:${taskId}`, {
			session,
			taskId,
			worker,
			run,
			profile: randomUUID(),
			person,
			expires: Date.now() + 60 * 60_000,
		});
	}
	check(session: string, taskId: string, run: string, person?: string) {
		const active = this.current(session, taskId);
		if (
			!active ||
			active.run !== run ||
			active.person !== person ||
			Date.now() >= active.expires
		)
			throw forbidden("browser: task is no longer active");
	}
	finish({
		session,
		taskId,
		worker,
		run,
	}: Pick<Run, "session" | "taskId" | "worker" | "run">) {
		const value = this.current(session, taskId);
		if (!value || value.run !== run || value.worker !== worker) return;
		this.#active.delete(`${session}:${taskId}`);
		this.#end(value);
	}
	endSession(session: string) {
		for (const run of this.#active.values())
			if (run.session === session) this.finish(run);
	}
	endWorker(session: string, worker: string) {
		for (const run of this.#active.values())
			if (run.session === session && run.worker === worker) this.finish(run);
	}
	expire(now: number) {
		for (const run of this.#active.values())
			if (run.expires <= now) this.finish(run);
	}
}
