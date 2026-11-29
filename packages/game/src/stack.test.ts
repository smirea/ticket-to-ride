import { describe, expect, test } from 'bun:test';
import { createStackEngine, emitFrames, stackFromSequence } from './stack';

type DemoFrame =
	| { t: 'step'; label: string }
	| { t: 'spawn-children'; id: string }
	| { t: 'wait'; id: string }
	| { t: 'loop' }
	| { t: 'game-over' };

type DemoState = { stack: DemoFrame[]; log: string[]; hp: number; skipWait: boolean };

type DemoCmd =
	| { type: 'CONTINUE' }
	| { type: 'HURT'; amount: number }
	| { type: 'SKIP_WAIT' }
	| { type: 'TRIGGER_LOOP' };

function demoEngine() {
	return createStackEngine<DemoState, DemoFrame, DemoCmd, string, { cue: string }>({
		getStack: state => state.stack,
		isWait: frame => frame.t === 'wait' || frame.t === 'game-over',
		interrupt: draft => {
			if (draft.hp <= 0 && draft.stack.at(-1)?.t !== 'game-over') {
				draft.stack = [{ t: 'game-over' }];
				draft.log.push('interrupt:game-over');
				return true;
			}
			return false;
		},
		pruneWait: (draft, frame) => frame.t === 'wait' && draft.skipWait,
		runAuto: (draft, frame) => {
			if (frame.t === 'step') draft.log.push(`step:${frame.label}`);
			else if (frame.t === 'spawn-children') {
				draft.log.push(`enter:${frame.id}`);
				emitFrames(draft.stack, { t: 'step', label: `${frame.id}-1` }, { t: 'step', label: `${frame.id}-2` });
			} else if (frame.t === 'loop') emitFrames(draft.stack, { t: 'loop' });
		},
		check: (state, cmd) => (cmd.type === 'CONTINUE' && state.stack.at(-1)?.t !== 'wait' ? 'Not waiting' : null),
		apply: (draft, cmd) => {
			if (cmd.type === 'CONTINUE') draft.stack.pop();
			else if (cmd.type === 'HURT') {
				draft.hp -= cmd.amount;
				emitFrames(draft.stack, { t: 'step', label: 'after-hurt' });
			} else if (cmd.type === 'SKIP_WAIT') draft.skipWait = true;
			else emitFrames(draft.stack, { t: 'loop' });
		},
		deriveEvents: (before, after) => after.log.slice(before.log.length),
		deriveCues: (before, after) => after.log.slice(before.log.length).map(entry => ({ cue: entry })),
		maxSteps: 50,
	});
}

describe('Effect Stack', () => {
	test('frames emitted in one step run in order, and a frame’s children run before the frames after it', () => {
		const result = demoEngine().step(
			{
				stack: stackFromSequence(
					{ t: 'wait', id: 'start' },
					{ t: 'spawn-children', id: 'A' },
					{ t: 'spawn-children', id: 'B' },
					{ t: 'step', label: 'done' },
				),
				log: [],
				hp: 10,
				skipWait: false,
			},
			{ type: 'CONTINUE' },
		);
		if (!result.ok) throw new Error(result.error);
		expect(result.state.log).toEqual([
			'enter:A',
			'step:A-1',
			'step:A-2',
			'enter:B',
			'step:B-1',
			'step:B-2',
			'step:done',
		]);
		expect(result.trace.map(frame => frame.t)).toEqual([
			'spawn-children',
			'step',
			'step',
			'spawn-children',
			'step',
			'step',
			'step',
		]);
	});

	test('an interrupt preempts queued frames and a satisfied wait is pruned on its own', () => {
		const engine = demoEngine();
		const hurt = engine.step(
			{
				stack: stackFromSequence({ t: 'wait', id: 'w' }, { t: 'step', label: 'never-runs' }),
				log: [],
				hp: 3,
				skipWait: false,
			},
			{ type: 'HURT', amount: 5 },
		);
		if (!hurt.ok) throw new Error(hurt.error);
		expect(hurt.state.stack).toEqual([{ t: 'game-over' }]);
		expect(hurt.state.log).toEqual(['interrupt:game-over']);

		const pruned = engine.step(
			{
				stack: stackFromSequence({ t: 'wait', id: 'w' }, { t: 'step', label: 'after-prune' }),
				log: [],
				hp: 10,
				skipWait: false,
			},
			{ type: 'SKIP_WAIT' },
		);
		if (!pruned.ok) throw new Error(pruned.error);
		expect(pruned.state.log).toEqual(['step:after-prune']);
		expect(pruned.state.stack).toEqual([]);
	});

	test('a session rejects illegal commands without notifying, tells subscribers what changed, and stops runaway loops', () => {
		const session = demoEngine().createSession({
			stack: stackFromSequence({ t: 'wait', id: 'w' }, { t: 'step', label: 'finished' }),
			log: [],
			hp: 10,
			skipWait: false,
		});
		const seen: { events: string[]; cues: { cue: string }[] }[] = [];
		const unsubscribe = session.subscribe(transition =>
			seen.push({ events: transition.events, cues: transition.cues }),
		);
		expect(session.dispatch({ type: 'CONTINUE' }).ok).toBe(true);
		expect(seen).toEqual([{ events: ['step:finished'], cues: [{ cue: 'step:finished' }] }]);
		expect(session.dispatch({ type: 'CONTINUE' })).toEqual({ ok: false, error: 'Not waiting' });
		expect(seen).toHaveLength(1);
		unsubscribe();
		expect(() => session.dispatch({ type: 'TRIGGER_LOOP' })).toThrow(/exceeded 50 steps/);
	});
});
