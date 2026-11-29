import { applyPatches, diff, frozen, type Patch } from '@repo/game';

/**
 * How a server keeps a viewer on its state: the whole of it on connect, then only what each change touched. A
 * viewer that applies a patch keeps every untouched part of its state as the object it was, so a reactive screen
 * redraws only what moved.
 */
export type StateMsg<T> = { t: 'state'; seq: number; state: T } | { t: 'patch'; seq: number; patch: Patch[] };

/** The sender's side, one per viewer. `seq` counts the messages sent, so a viewer can tell that it missed one. */
export class StateFeed<T> {
	#seq = 0;
	#sent: T | null = null;

	/** The message that brings the viewer from the state last given here to this one, or null when nothing changed. */
	next(state: T): StateMsg<T> | null {
		const before = this.#sent;
		this.#sent = state;
		if (before === null) return { t: 'state', seq: ++this.#seq, state };
		const patch = diff(before, state);
		return patch.length ? { t: 'patch', seq: ++this.#seq, patch } : null;
	}

	/** The whole state at the current `seq`, for a viewer that needs to start over. Null before the first state. */
	whole(): StateMsg<T> | null {
		return this.#sent === null ? null : { t: 'state', seq: this.#seq, state: this.#sent };
	}
}

/** The viewer's side. */
export class StateMirror<T> {
	#seq = 0;
	#state: T | null = null;

	/** Forgets the sender's position, so only a whole state is taken next. The state held stays readable. */
	reset(): void {
		this.#seq = Number.NaN;
	}

	/** The state after the message, or `'lost'` when an earlier message never arrived and a whole state is needed. */
	apply(msg: StateMsg<T>): T | 'lost' {
		if (msg.t === 'state') {
			this.#seq = msg.seq;
			return (this.#state = frozen(msg.state));
		}
		if (this.#state === null || msg.seq !== this.#seq + 1) return 'lost';
		this.#seq = msg.seq;
		return (this.#state = frozen(applyPatches(this.#state, msg.patch)));
	}
}
