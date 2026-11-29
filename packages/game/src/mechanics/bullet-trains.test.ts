import { describe, expect, test } from 'bun:test';
import { isTicketComplete, phaseOf } from '../engine';
import type { TrainColor } from '../ids';
import type { GameState } from '../state';
import { edit, firstTurn, play } from '../testing';

function japanTurn(players = 2): GameState {
	return edit(
		firstTurn({ mapId: 'japan', seed: 'bullet-trains', humanName: 'Player', botCount: players - 1 }),
		draft => {
			for (const player of draft.players) {
				player.tickets = [];
				player.hand = { ...player.hand, red: 0, blue: 0, locomotive: 0 };
			}
		},
	);
}

const claim = (state: GameState, routeId: string, paymentColor: TrainColor) =>
	play(state, { type: 'claim-route', playerId: 'player', routeId, paymentColor });

function finalBonuses(progress: number[]) {
	const state = edit(japanTurn(progress.length), draft => {
		draft.mechanics['bullet-trains']!.progress = Object.fromEntries(
			draft.players.map((player, index) => [player.id, progress[index]!]),
		);
		draft.finalRound = { triggeredBy: 'bot-1', turnsRemaining: 1 };
	});
	const next = play(state, { type: 'draw-train-deck', playerId: 'player' });
	const finished =
		phaseOf(next).type === 'game-over' ? next : play(next, { type: 'draw-train-deck', playerId: 'player' });
	return state.players.map(player =>
		finished.finalResults!.find(result => result.playerId === player.id)!.bonuses.map(bonus => bonus.points),
	);
}

describe('Japan bullet trains', () => {
	test('a bullet claim pays cards, places no trains, scores nothing and advances the bullet track', () => {
		const state = edit(japanTurn(), draft => {
			draft.players[0]!.hand.red = 3;
			draft.players[0]!.hand.locomotive = 1;
		});
		const next = claim(state, 'aomori-morioka-1', 'red');
		const player = next.players[0]!;
		expect([player.trains, player.score, player.hand.red, player.hand.locomotive]).toEqual([20, 0, 0, 0]);
		expect(next.mechanics['bullet-trains']).toEqual({
			supply: 15,
			progress: { player: 4, 'bot-1': 0 },
			routes: ['aomori-morioka-1'],
		});
	});

	test('a player without trains can still claim a bullet route', () => {
		const state = edit(japanTurn(), draft => {
			draft.players[0]!.trains = 0;
			draft.players[0]!.hand.blue = 2;
		});
		const next = claim(state, 'takasaki-tokyo-1', 'blue');
		expect(next.claimedRoutes['takasaki-tokyo-1']).toBe('player');
		expect(next.players[0]!.trains).toBe(0);
	});

	test('every player may use a claimed bullet route for tickets', () => {
		const state = edit(japanTurn(), draft => {
			draft.players[0]!.hand.red = 1;
			draft.claimedRoutes['tokyo-narita-1'] = 'bot-1';
		});
		const next = claim(state, 'tokyo-odawara-1', 'red');
		expect(isTicketComplete(next, 'bot-1', 'odawara-narita')).toBe(true);
		expect(isTicketComplete(next, 'player', 'odawara-narita')).toBe(false);
	});

	test('once the supply is gone, bullet routes are ordinary gray routes', () => {
		const state = edit(japanTurn(), draft => {
			draft.mechanics['bullet-trains']!.supply = 0;
			draft.players[0]!.hand.red = 4;
		});
		const next = claim(state, 'aomori-morioka-1', 'red');
		expect([next.players[0]!.trains, next.players[0]!.score]).toEqual([16, 7]);
		expect(next.mechanics['bullet-trains']).toEqual({ supply: 0, progress: { player: 0, 'bot-1': 0 }, routes: [] });
		expect(isTicketComplete(next, 'bot-1', 'takasaki-morioka')).toBe(false);
	});

	test('the last round waits until both the trains and the bullet supply are down to two', () => {
		const lowTrains = edit(japanTurn(), draft => {
			draft.players[0]!.trains = 2;
		});
		const drawn = play(play(lowTrains, { type: 'draw-train-deck', playerId: 'player' }), {
			type: 'draw-train-deck',
			playerId: 'player',
		});
		expect(drawn.finalRound).toBeNull();

		const lowSupply = edit(japanTurn(), draft => {
			draft.players[1]!.trains = 1;
			draft.mechanics['bullet-trains']!.supply = 3;
			draft.players[0]!.hand.blue = 2;
		});
		expect(claim(lowSupply, 'takasaki-tokyo-1', 'blue').finalRound).toEqual({
			triggeredBy: 'player',
			turnsRemaining: 2,
		});
	});

	test('the bullet track pays by rank; ties share a place and players with no bullet train lose 20', () => {
		expect(finalBonuses([9, 4, 4, 2, 0])).toEqual([[25], [15], [15], [-5], [-20]]);
		expect(finalBonuses([3, 5])).toEqual([[-10], [10]]);
	});
});
