import { describe, expect, test } from 'bun:test';
import { getRoute, step } from '../engine';
import type { ClaimOptions } from './types';
import { viewFor } from '../view';
import type { GameState } from '../state';
import { edit, firstTurn, play } from '../testing';

function pennsylvaniaTurn(players = 3): GameState {
	return edit(
		firstTurn({ mapId: 'pennsylvania', seed: 'stocks', humanName: 'Player', botCount: players - 1 }),
		draft => {
			for (const player of draft.players) {
				player.tickets = [];
				player.score = 0;
				for (const card of Object.keys(player.hand) as (keyof typeof player.hand)[]) player.hand[card] = 8;
			}
		},
	);
}

function claim(state: GameState, routeId: string, options?: ClaimOptions, playerId = 'player') {
	const color = getRoute(state, routeId)!.color;
	return step(state, {
		type: 'claim-route',
		playerId,
		routeId,
		paymentColor: color === 'gray' ? 'yellow' : color,
		...(options ? { options } : {}),
	});
}

function claimed(state: GameState, routeId: string, options?: ClaimOptions, playerId = 'player'): GameState {
	const result = claim(state, routeId, options, playerId);
	if (!result.ok) throw new Error(result.error);
	return result.state;
}

function finish(state: GameState): GameState {
	return play(
		edit(state, draft => {
			draft.finalRound = { triggeredBy: draft.players[1]!.id, turnsRemaining: 1 };
			draft.currentPlayerIndex = 0;
			draft.stack = [{ t: 'wait-turn' }];
			draft.faceUpTrainCards[0] = 'locomotive';
		}),
		{ type: 'draw-face-up', playerId: 'player', index: 0 },
	);
}

function stockLines(state: GameState, playerId: string) {
	return state
		.finalResults!.find(result => result.playerId === playerId)!
		.bonuses.filter(line => line.id.startsWith('stocks-'))
		.map(line => ({ id: line.id, points: line.points }));
}

describe('Pennsylvania stock shares', () => {
	test('claiming a route takes the top share of the chosen railroad', () => {
		const next = claimed(pennsylvaniaTurn(), 'harrisburg-gettysburg-1', { stockCompany: 'reading-railroad' });
		expect(next.mechanics.stocks).toEqual({
			taken: { 'reading-railroad': 1 },
			holdings: { player: [{ company: 'reading-railroad', number: 1 }], 'bot-1': [], 'bot-2': [] },
		});
	});

	test('the next player who takes that railroad gets the next share number', () => {
		let state = claimed(pennsylvaniaTurn(), 'reading-lancaster-1', { stockCompany: 'reading-railroad' });
		state = claimed(state, 'harrisburg-reading-1', { stockCompany: 'reading-railroad' }, 'bot-1');
		expect(state.mechanics.stocks!.holdings['bot-1']).toEqual([{ company: 'reading-railroad', number: 2 }]);
	});

	test('only railroads printed on the route can be chosen', () => {
		expect(claim(pennsylvaniaTurn(), 'harrisburg-gettysburg-1', { stockCompany: 'jersey-central-line' }).ok).toBe(
			false,
		);
	});

	test('a railroad with no shares left cannot be chosen, and a claim without a choice takes another', () => {
		const state = edit(pennsylvaniaTurn(), draft => {
			draft.mechanics.stocks!.taken['reading-railroad'] = 7;
		});
		expect(claim(state, 'harrisburg-gettysburg-1', { stockCompany: 'reading-railroad' }).ok).toBe(false);
		expect(claimed(state, 'harrisburg-gettysburg-1').mechanics.stocks!.holdings.player).toEqual([
			{ company: 'pennsylvania-railroad', number: 1 },
		]);
	});

	test('a route without logos grants no share', () => {
		expect(claimed(pennsylvaniaTurn(), 'pittsburgh-morgantown-1').mechanics.stocks!.holdings.player).toEqual([]);
	});

	test('majorities score by rank, ties go to the lowest share number and extra holders score nothing', () => {
		const share = (company: string, number: number) => ({ company, number });
		const done = finish(
			edit(pennsylvaniaTurn(4), draft => {
				draft.mechanics.stocks!.holdings = {
					player: [share('jersey-central-line', 2)],
					'bot-1': [share('jersey-central-line', 1)],
					'bot-2': [share('jersey-central-line', 3), share('pennsylvania-railroad', 1)],
					'bot-3': [],
				};
			}),
		);
		expect(stockLines(done, 'bot-1')).toEqual([{ id: 'stocks-jersey-central-line', points: 8 }]);
		expect(stockLines(done, 'player')).toEqual([{ id: 'stocks-jersey-central-line', points: 5 }]);
		expect(stockLines(done, 'bot-2')).toEqual([{ id: 'stocks-pennsylvania-railroad', points: 30 }]);
	});

	test('globetrotter pays 15 to everyone tied for the most completed tickets', () => {
		const done = finish(
			edit(pennsylvaniaTurn(), draft => {
				draft.claimedRoutes = { 'philadelphia-atlantic-city-1': 'player' };
				draft.players[0]!.tickets = ['philadelphia-atlantic-city'];
			}),
		);
		expect(done.finalResults!.find(result => result.playerId === 'player')!.bonuses).toContainEqual(
			expect.objectContaining({ id: 'globetrotter', points: 15 }),
		);
	});

	test('other players see how many shares each player holds, but not which, until the game is over', () => {
		const state = claimed(pennsylvaniaTurn(), 'harrisburg-gettysburg-1', { stockCompany: 'reading-railroad' });
		const rival = viewFor(state, 'bot-1');
		expect(rival.mechanics.stocks).toMatchObject({ myShares: [], shareCounts: { player: 1, 'bot-1': 0, 'bot-2': 0 } });
		expect(rival.mechanics.stocks!.allHoldings).toBeUndefined();
		expect(rival.events.find(event => event.type === 'take-shares')).toEqual({
			type: 'take-shares',
			playerId: 'player',
			turnNumber: 1,
		});
		expect(viewFor(state, 'player').mechanics.stocks!.myShares).toEqual([{ company: 'reading-railroad', number: 1 }]);
		expect(viewFor(finish(state), 'bot-1').mechanics.stocks!.allHoldings!.player).toEqual([
			{ company: 'reading-railroad', number: 1 },
		]);
	});
});

describe('Pennsylvania 2-player dummy shareholder', () => {
	test('each share taken also gives the dummy a share from the same route', () => {
		const next = claimed(pennsylvaniaTurn(2), 'scranton-wilkes-barre-stroudsburg-1', {
			stockCompany: 'jersey-central-line',
			dummyCompany: 'lehigh-valley-railroad',
		});
		expect(next.mechanics.stocks!.dummy).toEqual({ shares: [{ company: 'lehigh-valley-railroad', number: 1 }] });
		expect(viewFor(next, 'bot-1').mechanics.stocks!.dummy).toEqual({ count: 1 });
	});

	test('the dummy cannot take a share that the claimer just took last', () => {
		const state = edit(pennsylvaniaTurn(2), draft => {
			draft.mechanics.stocks!.taken['buffalo-rochester-pittsburgh-railway'] = 1;
		});
		const railroad = 'buffalo-rochester-pittsburgh-railway';
		expect(claim(state, 'warren-dubois-1', { stockCompany: railroad, dummyCompany: railroad }).ok).toBe(false);
		expect(
			claim(state, 'warren-dubois-1', { stockCompany: railroad, dummyCompany: 'erie-lackawanna-railway' }).ok,
		).toBe(true);
	});

	test('the dummy holds a place in the majority without scoring, as in the rulebook B&O example', () => {
		const bo = (number: number) => ({ company: 'baltimore-ohio-railroad', number });
		const done = finish(
			edit(pennsylvaniaTurn(2), draft => {
				draft.mechanics.stocks!.holdings = { player: [bo(1), bo(4)], 'bot-1': [bo(5)] };
				// Half of the dummy's four shares (two B&O) are revealed, whichever two the shuffle picks.
				draft.mechanics.stocks!.dummy = { shares: [bo(2), bo(3), bo(6), bo(7)] };
			}),
		);
		expect(done.mechanics.stocks!.dummy!.revealed).toHaveLength(2);
		expect(stockLines(done, 'player')).toEqual([{ id: 'stocks-baltimore-ohio-railroad', points: 20 }]);
		expect(stockLines(done, 'bot-1')).toEqual([{ id: 'stocks-baltimore-ohio-railroad', points: 9 }]);
	});

	test('a claim without a choice still takes a share for the claimer and the dummy', () => {
		const state = claimed(pennsylvaniaTurn(2), 'scranton-wilkes-barre-stroudsburg-1');
		expect(state.mechanics.stocks!.holdings.player).toHaveLength(1);
		expect(state.mechanics.stocks!.dummy!.shares).toHaveLength(1);
	});
});
