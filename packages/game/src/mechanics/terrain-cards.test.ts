import { describe, expect, test } from 'bun:test';
import { createGame, phaseOf, shortestTicketConnection } from '../engine';
import type { TrainHand } from '../ids';
import type { ClaimRouteCommand, GameState } from '../state';
import { viewFor } from '../view';
import { edit, firstTurn, handOf, play, rejection } from '../testing';

function africaTurn(botCount = 1, hand: Partial<TrainHand> = {}): GameState {
	return edit(firstTurn({ mapId: 'the-heart-of-africa', seed: 'terrain', humanName: 'Player', botCount }), draft => {
		for (const player of draft.players) {
			player.score = 0;
			player.tickets = [];
			player.hand = handOf({});
			draft.mechanics['terrain-cards']!.held[player.id] = { desert: 0, jungle: 0, mountain: 0 };
		}
		draft.players[0]!.hand = handOf(hand);
	});
}

const doubled = (
	routeId: string,
	paymentColor: ClaimRouteCommand['paymentColor'],
	locomotives = 0,
): ClaimRouteCommand => ({
	type: 'claim-route',
	playerId: 'player',
	routeId,
	paymentColor,
	options: { terrain: { locomotives } },
});

describe('Heart of Africa terrain cards', () => {
	test('a terrain draw keeps the second draw open after the train cards run out', () => {
		const state = edit(africaTurn(), draft => {
			draft.trainDeck = [];
			draft.trainDiscard = [];
		});
		const afterFirst = play(state, { type: 'draw-terrain-card', playerId: 'player', index: 0 });
		expect(phaseOf(afterFirst)).toEqual({ type: 'turn', drawsTaken: 1 });
		expect(play(afterFirst, { type: 'draw-terrain-card', playerId: 'player' }).currentPlayerIndex).toBe(1);
	});

	test('setup deals one terrain card to each player and lays two face up', () => {
		const terrain = createGame({ mapId: 'the-heart-of-africa', seed: 'setup', botCount: 3 }).mechanics[
			'terrain-cards'
		]!;
		expect(Object.values(terrain.held).map(hand => hand.desert + hand.jungle + hand.mountain)).toEqual([1, 1, 1, 1]);
		expect(terrain.faceUp).toHaveLength(2);
		expect(terrain.deck).toHaveLength(45 - 4 - 2);
	});

	test('a draw turn can mix a face-up terrain card with a train card', () => {
		const state = edit(africaTurn(), draft => {
			const terrain = draft.mechanics['terrain-cards']!;
			terrain.faceUp = ['jungle', 'desert'];
			terrain.deck.push('mountain');
			draft.trainDeck.push('green');
		});
		const afterTerrain = play(state, { type: 'draw-terrain-card', playerId: 'player', index: 0 });
		expect(phaseOf(afterTerrain)).toEqual({ type: 'turn', drawsTaken: 1 });
		expect(afterTerrain.mechanics['terrain-cards']!.held.player).toEqual({ desert: 0, jungle: 1, mountain: 0 });
		expect(afterTerrain.mechanics['terrain-cards']!.faceUp).toEqual(['desert', 'mountain']);
		const afterTrain = play(afterTerrain, { type: 'draw-train-deck', playerId: 'player' });
		expect(afterTrain.players[0]!.hand.green).toBe(1);
		expect(afterTrain.currentPlayerIndex).toBe(1);
	});

	test('two terrain cards, one blind, make a full draw turn', () => {
		const state = edit(africaTurn(), draft => {
			draft.mechanics['terrain-cards']!.deck.push('mountain', 'desert');
		});
		const afterFirst = play(state, { type: 'draw-train-deck', playerId: 'player' });
		const afterSecond = play(afterFirst, { type: 'draw-terrain-card', playerId: 'player' });
		expect(afterSecond.mechanics['terrain-cards']!.held.player).toEqual({ desert: 1, jungle: 0, mountain: 0 });
		expect(afterSecond.currentPlayerIndex).toBe(1);
	});

	test('a matching terrain card doubles the route and is discarded', () => {
		const state = edit(africaTurn(1, { white: 4 }), draft => {
			draft.mechanics['terrain-cards']!.held.player!.mountain = 2;
		});
		const next = play(state, doubled('beira-durban-1', 'white'));
		expect(next.players[0]!.score).toBe(14);
		expect(next.mechanics['terrain-cards']!.held.player!.mountain).toBe(0);
		expect(next.mechanics['terrain-cards']!.discard).toEqual(['mountain', 'mountain']);
	});

	test('gray routes are mountain routes', () => {
		const state = edit(africaTurn(1, { red: 3 }), draft => {
			draft.mechanics['terrain-cards']!.held.player = { desert: 3, jungle: 0, mountain: 1 };
		});
		expect(play(state, doubled('mocambique-beira-1', 'red')).players[0]!.score).toBe(8);
		const noMountain = edit(state, draft => {
			draft.mechanics['terrain-cards']!.held.player!.mountain = 0;
		});
		expect(rejection(noMountain, doubled('mocambique-beira-1', 'red'))).toBeDefined();
	});

	test('a rival holding more of the terrain blocks the doubling', () => {
		const state = edit(africaTurn(1, { black: 3 }), draft => {
			draft.mechanics['terrain-cards']!.held.player!.mountain = 1;
			draft.mechanics['terrain-cards']!.held['bot-1']!.mountain = 2;
		});
		expect(rejection(state, doubled('cape-town-port-elizabeth-1', 'black'))).toBeDefined();
	});

	test('a locomotive played as wild terrain ties the rival, as in the rulebook example', () => {
		const state = edit(africaTurn(1, { black: 3, locomotive: 1 }), draft => {
			draft.mechanics['terrain-cards']!.held.player!.mountain = 1;
			draft.mechanics['terrain-cards']!.held['bot-1']!.mountain = 2;
		});
		const next = play(state, doubled('cape-town-port-elizabeth-1', 'black', 1));
		expect(next.players[0]!.score).toBe(8);
		expect(next.players[0]!.hand.locomotive).toBe(0);
		expect(next.players[0]!.trains).toBe(42);
		expect(next.trainDiscard.filter(card => card === 'locomotive')).toHaveLength(1);
		expect(next.mechanics['terrain-cards']!.held.player!.mountain).toBe(1);
	});

	test('locomotives paying for the train cards cannot also be wild terrain', () => {
		const state = africaTurn(1, { black: 2, locomotive: 1 });
		expect(rejection(state, doubled('cape-town-port-elizabeth-1', 'black', 1))).toBeDefined();
	});

	test('separate country positions: Madagascar counts at either spot, routes into Nigeria do not join', () => {
		const madagascar = edit(africaTurn(), draft => {
			draft.claimedRoutes = { 'madagascar-1-durban-1': 'player', 'pretoria-durban-1': 'player' };
		});
		expect(shortestTicketConnection(madagascar, 'player', { cityA: 'madagascar', cityB: 'pretoria' })).toHaveLength(2);
		const nigeria = edit(africaTurn(), draft => {
			draft.claimedRoutes = { 'ngaoundere-nigeria-1-1': 'player', 'douala-nigeria-0-1': 'player' };
		});
		expect(shortestTicketConnection(nigeria, 'player', { cityA: 'douala', cityB: 'ngaoundere' })).toEqual([]);
		expect(shortestTicketConnection(nigeria, 'player', { cityA: 'nigeria', cityB: 'ngaoundere' })).toHaveLength(1);
	});

	test('most completed tickets earns the Globetrotter, shared on a tie, and there is no longest path bonus', () => {
		const state = edit(africaTurn(2), draft => {
			draft.claimedRoutes = {
				'salisbury-bulawayo-1': 'player',
				'bulawayo-pretoria-1': 'player',
				'salisbury-beira-1': 'bot-1',
				'mocambique-beira-1': 'bot-1',
			};
			draft.players[0]!.tickets = ['salisbury-pretoria'];
			draft.players[1]!.tickets = ['mocambique-salisbury'];
			draft.players[2]!.tickets = ['pretoria-cape-town'];
			draft.finalRound = { triggeredBy: 'bot-1', turnsRemaining: 1 };
			draft.trainDeck.push('red');
		});
		const ended = play(play(state, { type: 'draw-train-deck', playerId: 'player' }), {
			type: 'draw-train-deck',
			playerId: 'player',
		});
		const results = Object.fromEntries(ended.finalResults!.map(result => [result.playerId, result]));
		expect(results.player!.bonuses).toMatchObject([{ id: 'globetrotter', points: 10 }]);
		expect(results['bot-1']!.bonuses).toMatchObject([{ id: 'globetrotter', points: 10 }]);
		expect(results['bot-2']!.bonuses).toEqual([]);
		expect(results.player!.longestRouteBonus).toBe(0);
	});

	test('viewers see the terrain deck only as a count, and every held terrain card', () => {
		const state = africaTurn();
		const view = viewFor(state, 'bot-1');
		const terrain = state.mechanics['terrain-cards']!;
		expect(view.mechanics['terrain-cards']).toEqual({
			deckCount: terrain.deck.length,
			discardCount: terrain.discard.length,
			faceUp: terrain.faceUp,
			held: terrain.held,
		});
	});
});
