// Each socket has its own window. Sending is not displaying: a signaled socket can still be seconds ahead
// of the decoder. Keep at most one outstanding JPEG and one replaceable pending frame, never an input queue.
export class FrameWindow {
	readonly #send: (frame: Buffer) => boolean;
	#pending?: Buffer;
	#inFlight?: number;
	#timer?: ReturnType<typeof setTimeout>;
	#closed = false;
	constructor(send: (frame: Buffer) => boolean) {
		this.#send = send;
	}
	push(frame: Buffer) {
		if (this.#closed) return;
		this.#pending = frame;
		this.#drain();
	}
	acknowledge(seq: number) {
		if (this.#inFlight !== seq) return;
		this.#inFlight = undefined;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#drain();
	}
	reset() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#pending = undefined;
		this.#inFlight = undefined;
	}
	close() {
		this.#closed = true;
		this.reset();
	}
	#drain() {
		if (
			this.#closed ||
			this.#timer ||
			!this.#pending ||
			this.#inFlight !== undefined
		)
			return;
		if (!this.#send(this.#pending)) {
			this.#timer = setTimeout(() => {
				this.#timer = undefined;
				this.#drain();
			}, 75);
		} else {
			const seq = this.#pending.readUInt32BE(0);
			this.#inFlight = seq;
			this.#pending = undefined;
			// Also lets an older client with no acknowledgement catch up. No retry unless there is a NEW frame.
			this.#timer = setTimeout(() => this.acknowledge(seq), 1500);
		}
		this.#timer.unref();
	}
}
