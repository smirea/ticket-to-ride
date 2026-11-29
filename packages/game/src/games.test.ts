import { expect, test } from 'bun:test';
import { chooseBotCommand } from './bots';
import { createGame, isGameOver, step } from './engine';
import { violations } from './invariants';
import { GAME_MAPS } from './maps';
import { optionsFor } from './options';
import { createRecording, recordStep, replayRecording } from './record';
import { parseSave, toSave } from './save';
import { edit } from './testing';

test('seeded all-bot games on every map end with sound states, legal bot moves and exact replays', () => {
	for (const map of GAME_MAPS) {
		let state = edit(createGame({ mapId: map.id, seed: `bots-${map.id}`, botCount: 2 }), draft => {
			for (const player of draft.players) player.isBot = true;
		});
		let recording = createRecording(state);
		for (let moves = 0; !isGameOver(state); moves += 1) {
			if (moves > 1500) throw new Error(`${map.id} did not finish`);
			const cmd = chooseBotCommand(state);
			if (!cmd) throw new Error(`${map.id}: no bot could move`);
			if (moves % 25 === 0) {
				const keys = optionsFor(state, cmd.playerId).map(option => JSON.stringify(option.command));
				expect(keys.length).toBeGreaterThan(0);
			}
			const result = step(state, cmd);
			if (!result.ok) throw new Error(`${map.id}: ${result.error}`);
			recording = recordStep(recording, cmd, state, result.state);
			state = result.state;
		}
		expect({ map: map.id, problems: violations(state) }).toEqual({ map: map.id, problems: [] });
		expect(state.finalResults).toHaveLength(3);
		expect(parseSave(JSON.parse(JSON.stringify(toSave(state))))).toEqual(toSave(state));
		expect(replayRecording(recording).state).toEqual(state);
	}
});
