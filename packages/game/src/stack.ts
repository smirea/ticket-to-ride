import type { Draft } from 'immer';
import { current, isDraft, produce } from 'immer';

export type StackFrame = { readonly t: string };

function snapshotFrame<F extends StackFrame>(frame: F): F {
	return isDraft(frame) ? (current(frame as Draft<F>) as F) : frame;
}

type ActiveScope = { stack: StackFrame[]; batch: StackFrame[] };

const activeScopes: ActiveScope[] = [];

function findActiveScope(stack: StackFrame[]): ActiveScope | undefined {
	for (let index = activeScopes.length - 1; index >= 0; index -= 1) {
		if (activeScopes[index]!.stack === stack) return activeScopes[index]!;
	}
	return undefined;
}

/** Pushes `sequence` so `sequence[0]` sits on top of `stack` and executes first. */
export function pushSequence<F extends StackFrame>(stack: F[], sequence: readonly F[]): void {
	for (let index = sequence.length - 1; index >= 0; index -= 1) stack.push(sequence[index]!);
}

/** Builds a LIFO stack from a top-to-bottom execution sequence (`sequence[0]` runs first). */
export function stackFromSequence<F extends StackFrame>(...sequence: F[]): F[] {
	const stack: F[] = [];
	pushSequence(stack, sequence);
	return stack;
}

export function peekFrame<F extends StackFrame>(stack: readonly F[]): F | undefined {
	return stack.length > 0 ? stack[stack.length - 1] : undefined;
}

export function popFrame<F extends StackFrame>(stack: F[]): F | undefined {
	return stack.pop();
}

export function hasFrame<F extends StackFrame>(stack: readonly F[], predicate: (frame: F) => boolean): boolean {
	return findFrameTopDown(stack, predicate) !== undefined;
}

export function findFrameTopDown<F extends StackFrame>(
	stack: readonly F[],
	predicate: (frame: F) => boolean,
): F | undefined {
	for (let index = stack.length - 1; index >= 0; index -= 1) {
		const frame = stack[index]!;
		if (predicate(frame)) return frame;
	}
	return undefined;
}

/**
 * Buffers `emitFrames` calls made during `fn` in natural top-to-bottom FIFO order, then flushes the whole batch
 * onto the top of `stack`, so it runs before any paused parent frame.
 */
export function withFrameScope<F extends StackFrame, R>(stack: F[], fn: () => R): R {
	const parent = findActiveScope(stack);
	const scope: ActiveScope = { stack, batch: [] };
	activeScopes.push(scope);
	let ok = false;
	try {
		const result = fn();
		ok = true;
		return result;
	} finally {
		activeScopes.pop();
		if (ok && scope.batch.length > 0) {
			if (parent) parent.batch.push(...scope.batch);
			else pushSequence(stack, scope.batch as F[]);
		}
	}
}

/** Emits frames to execute next. Inside one `withFrameScope`, emissions keep FIFO order. */
export function emitFrames<F extends StackFrame>(stack: F[], ...frames: F[]): void {
	if (frames.length === 0) return;
	const scope = findActiveScope(stack);
	if (scope) scope.batch.push(...frames);
	else pushSequence(stack, frames);
}

export type ResolveStackOptions<State, Frame extends StackFrame> = {
	getStack: (state: State) => Frame[];
	isWait: (frame: Frame) => boolean;
	runAuto: (draft: State, frame: Frame) => void;
	/** Preemption hook, e.g. an instant game over. Returns true when it rewrote the stack. */
	interrupt?: (draft: State) => boolean;
	/** Pops wait frames whose stop condition already holds. */
	pruneWait?: (draft: State, frame: Frame) => boolean;
	maxSteps?: number;
};

/** Runs automatic frames until the top frame needs input or the stack is empty, returning what ran or was pruned. */
export function resolveStack<State, Frame extends StackFrame>(
	draft: State,
	options: ResolveStackOptions<State, Frame>,
): Frame[] {
	const maxSteps = options.maxSteps ?? 10_000;
	const trace: Frame[] = [];
	let steps = 0;
	while (true) {
		if (options.interrupt?.(draft)) {
			if (++steps > maxSteps) throw new Error(`Effect stack exceeded ${maxSteps} steps (interrupt loop)`);
			continue;
		}
		const stack = options.getStack(draft);
		const top = peekFrame(stack);
		if (!top) return trace;
		if (options.isWait(top)) {
			if (options.pruneWait?.(draft, top)) {
				if (++steps > maxSteps) throw new Error(`Effect stack exceeded ${maxSteps} steps while pruning '${top.t}'`);
				trace.push(snapshotFrame(stack.pop()!));
				continue;
			}
			return trace;
		}
		if (++steps > maxSteps) throw new Error(`Effect stack exceeded ${maxSteps} steps at frame '${top.t}'`);
		const frame = stack.pop()!;
		trace.push(snapshotFrame(frame));
		withFrameScope(stack, () => options.runAuto(draft, frame));
	}
}

export type StackStepResult<State, Frame extends StackFrame, Ev, Cue> =
	| { ok: true; state: State; events: Ev[]; cues: Cue[]; trace: Frame[] }
	| { ok: false; error: string };

export type StackTransition<State, Frame extends StackFrame, Cmd, Ev, Cue> = {
	command: Cmd;
	before: State;
	after: State;
	events: Ev[];
	cues: Cue[];
	trace: Frame[];
};

export type StackListener<State, Frame extends StackFrame, Cmd, Ev, Cue> = (
	transition: StackTransition<State, Frame, Cmd, Ev, Cue>,
) => void;

export type StackSession<State, Frame extends StackFrame, Cmd, Ev, Cue> = {
	readonly state: State;
	check: (cmd: Cmd) => string | null;
	dispatch: (cmd: Cmd) => StackStepResult<State, Frame, Ev, Cue>;
	subscribe: (listener: StackListener<State, Frame, Cmd, Ev, Cue>) => () => void;
	replaceState: (next: State) => void;
};

export type StackEngineConfig<State, Frame extends StackFrame, Cmd, Ev, Cue> = {
	getStack: (state: State) => Frame[];
	isWait: (frame: Frame) => boolean;
	runAuto: (draft: State, frame: Frame) => void;
	interrupt?: (draft: State) => boolean;
	pruneWait?: (draft: State, frame: Frame) => boolean;
	check: (state: State, cmd: Cmd) => string | null;
	apply: (draft: State, cmd: Cmd) => void;
	afterStep?: (before: State, after: State, cmd: Cmd, trace: readonly Frame[]) => State;
	deriveEvents?: (before: State, after: State, cmd: Cmd, trace: readonly Frame[]) => Ev[];
	deriveCues?: (before: State, after: State, cmd: Cmd, trace: readonly Frame[]) => Cue[];
	maxSteps?: number;
};

export type StackEngine<State, Frame extends StackFrame, Cmd, Ev, Cue> = {
	check: (state: State, cmd: Cmd) => string | null;
	step: (state: State, cmd: Cmd) => StackStepResult<State, Frame, Ev, Cue>;
	createSession: (initialState: State) => StackSession<State, Frame, Cmd, Ev, Cue>;
};

export function createStackEngine<State, Frame extends StackFrame, Cmd, Ev = never, Cue = never>(
	config: StackEngineConfig<State, Frame, Cmd, Ev, Cue>,
): StackEngine<State, Frame, Cmd, Ev, Cue> {
	const step = (state: State, cmd: Cmd): StackStepResult<State, Frame, Ev, Cue> => {
		const error = config.check(state, cmd);
		if (error !== null) return { ok: false, error };
		let trace: Frame[] = [];
		const produced = produce(state, draft => {
			const typed = draft as State;
			withFrameScope(config.getStack(typed), () => config.apply(typed, cmd));
			trace = resolveStack(typed, config);
		});
		const nextState = config.afterStep ? config.afterStep(state, produced, cmd, trace) : produced;
		const events = config.deriveEvents?.(state, nextState, cmd, trace) ?? [];
		const cues = config.deriveCues?.(state, nextState, cmd, trace) ?? [];
		return { ok: true, state: nextState, events, cues, trace };
	};

	const createSession = (initialState: State): StackSession<State, Frame, Cmd, Ev, Cue> => {
		let state = initialState;
		const listeners = new Set<StackListener<State, Frame, Cmd, Ev, Cue>>();
		return {
			get state() {
				return state;
			},
			check: cmd => config.check(state, cmd),
			dispatch(cmd) {
				const before = state;
				const result = step(before, cmd);
				if (!result.ok) return result;
				state = result.state;
				const transition: StackTransition<State, Frame, Cmd, Ev, Cue> = {
					command: cmd,
					before,
					after: state,
					events: result.events,
					cues: result.cues,
					trace: result.trace,
				};
				for (const listener of listeners) listener(transition);
				return result;
			},
			subscribe(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			replaceState(next) {
				state = next;
			},
		};
	};

	return { check: config.check, step, createSession };
}
