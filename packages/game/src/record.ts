import { createGameSession } from './engine';
import { phaseOf } from './rules';
import { parseSave, toSave } from './save';
import type { Command, GameState, Phase, Save } from './state';

export interface RecordedStep {
	index: number;
	command: Command;
	phaseBefore: Phase['type'];
	phaseAfter: Phase['type'];
}

/** A game as played: the save it started from and every accepted command after it, in order. */
export interface GameRecording {
	version: 1;
	initial: Save;
	steps: RecordedStep[];
}

export function createRecording(initial: Save | GameState): GameRecording {
	return {
		version: 1,
		initial: toSave('version' in initial && 'state' in initial ? initial.state : initial),
		steps: [],
	};
}

export function recordStep(
	recording: GameRecording,
	command: Command,
	before: GameState,
	after: GameState,
): GameRecording {
	const step: RecordedStep = {
		index: recording.steps.length,
		command: JSON.parse(JSON.stringify(command)) as Command,
		phaseBefore: phaseOf(before).type,
		phaseAfter: phaseOf(after).type,
	};
	return { ...recording, steps: [...recording.steps, step] };
}

/** Plays a recording again from its initial save; throws at the first command the rules no longer accept. */
export function replayRecording(recording: GameRecording): { state: GameState; stepCount: number } {
	const session = createGameSession({ save: parseSave(recording.initial) });
	for (const step of recording.steps) {
		const phase = phaseOf(session.state).type;
		const result = session.dispatch(step.command);
		if (!result.ok) throw new Error(`Replay rejected step ${step.index} (${phase}): ${result.error}`);
	}
	return { state: session.state, stepCount: recording.steps.length };
}
