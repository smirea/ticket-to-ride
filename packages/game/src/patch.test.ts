import { expect, test } from 'bun:test';
import { step } from './engine';
import { applyPatches, diff } from './patch';
import { createDebugClaimScenario, DEBUG_ROUTE_ID } from './scenarios';
import { viewFor } from './view';

test('patches between two values rebuild the second, keeping untouched branches of the first', () => {
	const before = {
		players: [
			{ id: 'a', hand: { red: 1 } },
			{ id: 'b', hand: { red: 2 } },
		],
		deck: ['red', 'blue', 'green', 'white'],
		gone: true,
	};
	const after = {
		players: [
			{ id: 'a', hand: { red: 3 } },
			{ id: 'b', hand: { red: 2 } },
		],
		deck: ['green', 'white'],
		added: { x: 1 },
	};
	const patched = applyPatches(before, diff(before, after));
	expect(patched).toEqual(after as never);
	expect(patched.players[1]).toBe(before.players[1]!);
	expect(before.deck).toEqual(['red', 'blue', 'green', 'white']);
	expect(diff(after, after)).toEqual([]);
});

test('patching one player view into the next reproduces it exactly', () => {
	const state = createDebugClaimScenario();
	const result = step(state, {
		type: 'claim-route',
		playerId: 'player',
		routeId: DEBUG_ROUTE_ID,
		paymentColor: 'purple',
	});
	if (!result.ok) throw new Error(result.error);
	for (const viewer of ['player', 'bot-1']) {
		const before = viewFor(state, viewer);
		const after = viewFor(result.state, viewer);
		const patched = applyPatches(before, JSON.parse(JSON.stringify(diff(before, after))));
		expect(patched).toEqual(after);
		expect(patched.faceUpTrainCards).toBe(before.faceUpTrainCards);
	}
});
