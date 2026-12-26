import type { ChildProcess } from "node:child_process";

/** The profile engine strips all events except tab, download and frame events. */
export type CdpEvent = {
	readonly method: string;
	readonly params: Record<string, unknown>;
	readonly sessionId?: string;
};
type Pending = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

// Private, inherited IPC to a single engine. Never reissue a call across an engine failure: it may have run.
export class ProfileChannel {
	readonly #child: ChildProcess;
	readonly #pending = new Map<number, Pending>();
	readonly #listeners = new Set<(event: CdpEvent) => void>();
	#nextId = 1;
	#closed = false;
	constructor(child: ChildProcess) {
		this.#child = child;
		child.once("disconnect", () => this.close());
		child.once("error", () => this.close());
		child.once("exit", () => this.close());
		child.on("message", (message: unknown) => {
			if (this.#closed || !isRecord(message)) return;
			if (typeof message.id === "number") {
				const call = this.#pending.get(message.id);
				if (!call) return;
				this.#pending.delete(message.id);
				if (typeof message.error === "string")
					call.reject(new Error(message.error));
				else call.resolve(message.result);
			} else if (
				typeof message.method === "string" &&
				isRecord(message.params)
			) {
				for (const listener of this.#listeners) {
					try {
						listener(message as CdpEvent);
					} catch {
						/* A detached viewer cannot take down a profile. */
					}
				}
			}
		});
	}
	send<T = unknown>(
		method: string,
		params?: Record<string, unknown>,
		sessionId?: string,
	): Promise<T> {
		if (this.#closed || !this.#child.connected)
			return Promise.reject(new Error("browser: engine is closed"));
		if (this.#pending.size >= 512)
			return Promise.reject(new Error("browser: busy"));
		const id = this.#nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new Error(`browser: ${method} timed out`));
			}, 20000);
			this.#pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value as T);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			try {
				this.#child.send({ id, method, params, sessionId }, (error) => {
					if (error) this.close();
				});
			} catch {
				this.close();
			}
		});
	}
	onEvent(listener: (event: CdpEvent) => void) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
	close() {
		if (this.#closed) return;
		this.#closed = true;
		for (const pending of this.#pending.values())
			pending.reject(new Error("browser: engine connection closed"));
		this.#pending.clear();
		this.#listeners.clear();
		if (this.#child.connected) this.#child.disconnect();
	}
}
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
