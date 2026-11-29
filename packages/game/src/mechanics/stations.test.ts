import { describe, expect, test } from 'bun:test';
import { createGame, isTicketComplete, phaseOf } from '../engine';
import type { TrainHand } from '../ids';
import type { GameState } from '../state';
import { edit, handOf, keepOpening, play, rejection } from '../testing';

function europeTurn(hand: Partial<TrainHand> = {}): GameState {
	const state = createGame({ mapId: 'europe', seed: 'stations', botCount: 1 });
	return edit(keepOpening(keepOpening(state, 'player'), 'bot-1'), draft => {
		draft.players[0]!.hand = handOf(hand);
	});
}

// Hands the turn back to the first player without changing anything else.
const backToFirst = (state: GameState) =>
	edit(state, draft => {
		draft.currentPlayerIndex = 0;
	});

const build = (cityId: string, paymentColor: 'red' | 'blue' | 'green', locomotives: number) =>
	({ type: 'build-station', playerId: 'player', cityId, paymentColor, locomotives }) as const;

describe('stations', () => {
	test('stations cost 1, 2 and 3 cards of one color, one per city and three per player', () => {
		let state = play(europeTurn({ red: 2, blue: 1, locomotive: 3 }), build('paris', 'blue', 0));
		expect(state.mechanics.stations).toEqual({ cities: { paris: 'player' } });
		expect(state.players[0]!.hand).toMatchObject({ blue: 0, red: 2, locomotive: 3 });
		expect(state.currentPlayerIndex).toBe(1);

		state = backToFirst(state);
		expect(rejection(state, build('paris', 'red', 0))).toBeDefined();
		expect(rejection(state, build('wien', 'blue', 1))).toBeDefined();
		state = backToFirst(play(state, build('wien', 'red', 0)));
		state = play(state, build('roma', 'green', 3));
		expect(state.players[0]!.hand).toEqual(handOf({}));
		expect(state.trainDiscard.slice(-6).sort()).toEqual([
			'blue',
			'locomotive',
			'locomotive',
			'locomotive',
			'red',
			'red',
		]);

		state = edit(backToFirst(state), draft => {
			draft.players[0]!.hand.red = 5;
		});
		expect(rejection(state, build('riga', 'red', 0))).toBeDefined();
	});

	test('each station borrows the one opponent route worth the most ticket points, and unused stations score', () => {
		let state = edit(europeTurn({ red: 3 }), draft => {
			const [player, rival] = draft.players;
			player!.tickets = ['paris-zagrab', 'barcelona-munchen'];
			rival!.tickets = [];
			for (const routeId of [
				'brest-paris-1',
				'paris-zurich-1',
				'venezia-zagrab-1',
				'barcelona-marseille-1',
				'zurich-marseille-1',
			]) {
				draft.claimedRoutes[routeId] = player!.id;
			}
			draft.claimedRoutes['zurich-venezia-1'] = rival!.id;
			draft.claimedRoutes['munchen-zurich-1'] = rival!.id;
		});

		state = play(state, build('zurich', 'red', 0));
		expect(isTicketComplete(state, 'player', 'barcelona-munchen')).toBe(true);
		expect(isTicketComplete(state, 'player', 'paris-zagrab')).toBe(false);

		state = edit(backToFirst(state), draft => {
			draft.finalRound = { triggeredBy: 'bot-1', turnsRemaining: 1 };
		});
		state = play(state, build('venezia', 'red', 0));
		expect(phaseOf(state).type).toBe('game-over');
		const result = state.finalResults!.find(item => item.playerId === 'player')!;
		expect(result.ticketPoints).toBe(15);
		expect(result.completedTickets).toBe(2);
		expect(result.bonuses).toMatchObject([{ id: 'unused-stations', points: 4 }]);
		expect(state.finalResults!.find(item => item.playerId === 'bot-1')!.bonuses).toMatchObject([
			{ id: 'unused-stations', points: 12 },
		]);
	});
});
