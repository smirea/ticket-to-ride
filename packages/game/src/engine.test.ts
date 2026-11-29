import { describe, expect, test } from 'bun:test';
import { chooseBotCommand, playBotTurns } from './bots';
import {
	calculateLongestPath,
	canClaimRoute,
	createGame,
	phaseOf,
	step,
	validateCommand,
	type CreateGameOptions,
} from './engine';
import { PLAYER_COLORS, TRAIN_CARDS, type TrainCard } from './ids';
import { routePayments } from './options';
import { parseSave, toSave } from './save';
import { DEBUG_ROUTE_ID, createDebugClaimScenario, createDebugFinalRoundScenario } from './scenarios';
import type { GameState } from './state';
import { edit, firstTurn, handOf, keepOpening, play, rejection, replayHistory } from './testing';

function finishTicketSelection(state: GameState): GameState {
	return playBotTurns(keepOpening(state, 'player'));
}

const claimDebugRoute = (state: GameState) =>
	play(state, { type: 'claim-route', playerId: 'player', routeId: DEBUG_ROUTE_ID, paymentColor: 'purple' });

// Ends the game with the first player's next move, a face-up locomotive.
function finishWithLocomotive(state: GameState): GameState {
	const ready = edit(state, draft => {
		draft.faceUpTrainCards[0] = 'locomotive';
	});
	return play(ready, { type: 'draw-face-up', playerId: 'player', index: 0 });
}

describe('classic USA setup', () => {
	test('a seed always deals the same serializable game, with four cards per hand and five face up', () => {
		const first = createGame({ seed: 'same-game', botCount: 3 });
		const second = createGame({ seed: 'same-game', botCount: 3 });
		expect(first).toEqual(second);
		expect(JSON.parse(JSON.stringify(first))).toEqual(first);
		expect(first.players.every(player => Object.values(player.hand).reduce((a, b) => a + b) === 4)).toBe(true);
		expect(first.faceUpTrainCards).toHaveLength(5);
		expect(phaseOf(first)).toEqual({ type: 'opening-tickets' });
	});

	test('every player count gets 45 trains each, 110 train cards and 30 tickets in play', () => {
		for (let botCount = 1; botCount <= 4; botCount += 1) {
			const state = createGame({ seed: `supply-${botCount}`, botCount });
			expect(state.players).toHaveLength(botCount + 1);
			expect(state.players.every(player => player.trains === 45 && player.score === 0)).toBe(true);
			const trainCards = [
				...state.trainDeck,
				...state.trainDiscard,
				...state.faceUpTrainCards,
				...state.players.flatMap(player => TRAIN_CARDS.flatMap(card => Array<TrainCard>(player.hand[card]).fill(card))),
			];
			expect(trainCards).toHaveLength(110);
			for (const card of TRAIN_CARDS) {
				expect(trainCards.filter(candidate => candidate === card)).toHaveLength(card === 'locomotive' ? 14 : 12);
			}
			const offeredTickets = Object.values(state.openingTicketOffers).flat();
			expect(state.destinationDeck.length + offeredTickets.length).toBe(30);
		}
	});

	test('the chosen starting player goes first and seating order stays clockwise', () => {
		const state = createGame({
			seed: 'starting-traveler',
			startingPlayerId: 'b',
			players: [
				{ id: 'a', name: 'Ada', color: 'red', isBot: false },
				{ id: 'b', name: 'Bea', color: 'blue', isBot: false },
				{ id: 'c', name: 'Cy', color: 'green', isBot: false },
			],
		});
		expect(state.players.map(player => player.id)).toEqual(['b', 'c', 'a']);
		expect(state.currentPlayerIndex).toBe(0);
		expect(Object.keys(state.openingTicketOffers)).toEqual(['b', 'c', 'a']);
	});

	test('a player must keep at least two opening tickets', () => {
		const state = createGame({ seed: 'tickets', botCount: 1 });
		const offer = state.openingTicketOffers.player!;
		expect(
			rejection(state, { type: 'keep-opening-tickets', playerId: 'player', ticketIds: offer.slice(0, 1) }),
		).toBeDefined();
		expect(
			rejection(state, { type: 'keep-opening-tickets', playerId: 'player', ticketIds: [offer[0]!, offer[0]!] }),
		).toBeDefined();

		const valid = keepOpening(state, 'player');
		expect(valid.players[0]!.tickets).toEqual(offer.slice(0, 2));
		expect(phaseOf(valid)).toEqual({ type: 'opening-tickets' });
		expect(Object.keys(valid.openingTicketOffers)).toEqual(['bot-1']);
		const afterBots = playBotTurns(valid);
		expect(phaseOf(afterBots)).toEqual({ type: 'turn', drawsTaken: 0 });
		expect(afterBots.currentPlayerIndex).toBe(0);
		expect(afterBots.players[1]!.tickets).toHaveLength(2);
	});
});

describe('turn rules', () => {
	test('after one train card a player may only draw a second, and nothing is accepted once the game is over', () => {
		const state = finishTicketSelection(createGame({ seed: 'machine-lifecycle', botCount: 1 }));
		const firstDraw = play(state, { type: 'draw-train-deck', playerId: 'player' });
		expect(phaseOf(firstDraw)).toEqual({ type: 'turn', drawsTaken: 1 });
		expect(
			rejection(firstDraw, {
				type: 'claim-route',
				playerId: 'player',
				routeId: DEBUG_ROUTE_ID,
				paymentColor: 'purple',
			}),
		).toBeDefined();
		expect(rejection(firstDraw, { type: 'draw-destination-tickets', playerId: 'player' })).toBeDefined();

		const finished = finishWithLocomotive(createDebugFinalRoundScenario());
		expect(phaseOf(finished).type).toBe('game-over');
		expect(rejection(finished, { type: 'draw-train-deck', playerId: 'player' })).toBe('The game is over.');
	});

	test('only the current player may act, and a command names its actor', () => {
		const state = finishTicketSelection(createGame({ seed: 'actor', botCount: 1 }));
		expect(rejection(state, { type: 'draw-train-deck', playerId: 'bot-1' })).toBe('It is not your turn.');
		expect(rejection(state, { type: 'draw-train-deck', playerId: 'stranger' })).toBe('Unknown player.');
	});

	test('drawing two train cards ends the turn', () => {
		const state = finishTicketSelection(createGame({ seed: 'draw', botCount: 1 }));
		const before = Object.values(state.players[0]!.hand).reduce((a, b) => a + b);
		const firstDraw = play(state, { type: 'draw-train-deck', playerId: 'player' });
		expect(firstDraw.currentPlayerIndex).toBe(0);
		const secondDraw = play(firstDraw, { type: 'draw-train-deck', playerId: 'player' });
		expect(secondDraw.currentPlayerIndex).toBe(1);
		expect(Object.values(secondDraw.players[0]!.hand).reduce((a, b) => a + b)).toBe(before + 2);
	});

	test('a face-up locomotive ends the turn immediately', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'locomotive', botCount: 1 })), draft => {
			draft.faceUpTrainCards[2] = 'locomotive';
		});
		const next = play(state, { type: 'draw-face-up', playerId: 'player', index: 2 });
		expect(next.players[0]!.hand.locomotive).toBe(state.players[0]!.hand.locomotive + 1);
		expect(next.currentPlayerIndex).toBe(1);
	});

	test('claiming a colored route pays its cards, places its trains, scores it and ends the turn', () => {
		const state = createDebugClaimScenario();
		const next = claimDebugRoute(state);
		expect(next.claimedRoutes[DEBUG_ROUTE_ID]).toBe('player');
		expect(next.players[0]!.hand.purple).toBe(0);
		expect(next.players[0]!.score).toBe(4);
		expect(next.players[0]!.trains).toBe(42);
		expect(next.currentPlayerIndex).toBe(1);
		expect(state.claimedRoutes[DEBUG_ROUTE_ID]).toBeUndefined();
	});

	test('a route takes only its own color, and with two players the other half of a double route closes', () => {
		const state = createDebugClaimScenario();
		expect(canClaimRoute(state, 'player', DEBUG_ROUTE_ID, 'yellow')).not.toBeNull();
		const claimed = edit(claimDebugRoute(state), draft => {
			draft.players[1]!.hand.yellow = 3;
		});
		expect(canClaimRoute(claimed, 'bot-1', 'san-francisco-los-angeles-yellow-a', 'yellow')).not.toBeNull();
	});
});

describe('destination tickets', () => {
	test('a ticket draw offers three, keeps at least one, returns the rest to the bottom and ends the turn', () => {
		const state = finishTicketSelection(createGame({ seed: 'mid-game-tickets', botCount: 1 }));
		const deckBefore = state.destinationDeck.length;
		const drawn = play(state, { type: 'draw-destination-tickets', playerId: 'player' });
		const phase = phaseOf(drawn);
		if (phase.type !== 'ticket-selection') throw new Error('expected a ticket offer');
		expect(phase).toMatchObject({ minimum: 1, playerId: 'player' });
		expect(phase.ticketIds).toHaveLength(3);

		expect(rejection(drawn, { type: 'keep-tickets', playerId: 'player', ticketIds: [] })).toBeDefined();
		const [kept, ...returned] = phase.ticketIds;
		const next = play(drawn, { type: 'keep-tickets', playerId: 'player', ticketIds: [kept!] });
		expect(next.players[0]!.tickets).toContain(kept);
		expect(next.currentPlayerIndex).toBe(1);
		expect(next.destinationDeck.slice(0, returned.length)).toEqual(returned);
		expect(next.destinationDeck).toHaveLength(deckBefore - 1);
	});

	test('players choose opening tickets once each, in any order, before the first turn', () => {
		const options: CreateGameOptions = {
			seed: 'local-players',
			players: [
				{ id: 'a', name: 'Ada', color: 'red', isBot: false },
				{ id: 'b', name: 'Bea', color: 'blue', isBot: false },
			],
		};
		const state = createGame(options);
		const offers = state.openingTicketOffers;
		expect(rejection(state, { type: 'draw-train-deck', playerId: 'a' })).toBeDefined();

		const bFirst = keepOpening(state, 'b', 3);
		expect(phaseOf(bFirst)).toEqual({ type: 'opening-tickets' });
		expect(rejection(bFirst, { type: 'keep-opening-tickets', playerId: 'b', ticketIds: offers.b! })).toBeDefined();
		const started = keepOpening(bFirst, 'a');
		expect(phaseOf(started)).toEqual({ type: 'turn', drawsTaken: 0 });
		expect(started.currentPlayerIndex).toBe(0);
		expect(started.openingTicketOffers).toEqual({});
		expect(started.players.map(player => player.tickets)).toEqual([offers.a!.slice(0, 2), offers.b!]);

		const aFirst = keepOpening(keepOpening(state, 'a'), 'b', 3);
		expect(aFirst.players).toEqual(started.players);
		expect(phaseOf(aFirst)).toEqual(phaseOf(started));
		expect(replayHistory(options, started.history)).toEqual(started);
	});

	test('a pending ticket offer survives a save and restore', () => {
		const state = finishTicketSelection(createGame({ seed: 'mid-turn-save', botCount: 1 }));
		const drawn = play(state, { type: 'draw-destination-tickets', playerId: 'player' });
		const restored = parseSave(JSON.parse(JSON.stringify(toSave(drawn)))).state;
		expect(restored).toEqual(drawn);
		const phase = phaseOf(restored);
		if (phase.type !== 'ticket-selection') throw new Error('expected a ticket offer');
		expect(
			rejection(restored, { type: 'keep-tickets', playerId: 'player', ticketIds: [phase.ticketIds[0]!] }),
		).toBeUndefined();
	});

	test('a ticket draw offers all that remain when fewer than three are left', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'last-tickets', botCount: 1 })), draft => {
			draft.destinationDeck = draft.destinationDeck.slice(-2);
		});
		const drawn = play(state, { type: 'draw-destination-tickets', playerId: 'player' });
		const phase = phaseOf(drawn);
		expect(phase.type === 'ticket-selection' && phase.ticketIds).toHaveLength(2);
		expect(drawn.destinationDeck).toHaveLength(0);
	});
});

describe('train card edge cases', () => {
	test('a player may pass only when nothing can be drawn or claimed, and the game ends once everyone passes', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'stalled-table', botCount: 1 })), draft => {
			draft.trainDeck = [];
			draft.trainDiscard = [];
			draft.destinationDeck = [];
			for (const player of draft.players) player.hand = handOf({});
		});
		expect(
			rejection(
				edit(state, draft => {
					draft.destinationDeck = ['boston-miami'];
				}),
				{ type: 'pass', playerId: 'player' },
			),
		).toBeDefined();

		const first = play(state, { type: 'pass', playerId: 'player' });
		expect(first.currentPlayerIndex).toBe(1);
		expect(chooseBotCommand(first)).toEqual({ type: 'pass', playerId: 'bot-1' });
		const second = play(first, { type: 'pass', playerId: 'bot-1' });
		expect(phaseOf(second).type).toBe('game-over');
		expect(second.events.filter(event => event.type === 'pass')).toHaveLength(2);
	});

	test('a short market restocks to five once the discards are reshuffled', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'short-market', botCount: 1 })), draft => {
			draft.trainDeck = [];
			draft.trainDiscard = [];
			draft.faceUpTrainCards = ['red', 'blue', 'green'];
			draft.players[0]!.hand = handOf({ purple: 3 });
		});
		const next = claimDebugRoute(state);
		expect(next.faceUpTrainCards).toHaveLength(5);
		expect(next.trainDiscard).toHaveLength(0);
	});

	test('an empty deck reshuffles the discards the same way after a save and restore', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'reshuffle', botCount: 1 })), draft => {
			draft.trainDiscard.push(...draft.trainDeck);
			draft.trainDeck = [];
		});
		const restored = parseSave(JSON.parse(JSON.stringify(toSave(state)))).state;
		const first = play(state, { type: 'draw-train-deck', playerId: 'player' });
		const second = play(restored, { type: 'draw-train-deck', playerId: 'player' });
		expect(second).toEqual(first);
		expect(first.trainDiscard).toHaveLength(0);
		expect(first.trainDeck).toHaveLength(state.trainDiscard.length - 1);
	});

	test('a market showing three locomotives is discarded and dealt again', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'market-reset', botCount: 1 })), draft => {
			draft.faceUpTrainCards = ['red', 'locomotive', 'locomotive', 'blue', 'green'];
			draft.trainDeck = ['white', 'black', 'yellow', 'orange', 'purple', 'locomotive'];
			draft.trainDiscard = [];
		});
		const next = play(state, { type: 'draw-face-up', playerId: 'player', index: 0 });
		expect(next.faceUpTrainCards).toEqual(['purple', 'orange', 'yellow', 'black', 'white']);
		expect(next.trainDiscard.filter(card => card === 'locomotive')).toHaveLength(3);
	});

	test('a blind locomotive counts as one draw, but a face-up locomotive cannot be the second draw', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'second-wild', botCount: 1 })), draft => {
			draft.trainDeck = ['locomotive'];
			draft.trainDiscard = ['red'];
		});
		const blind = play(state, { type: 'draw-train-deck', playerId: 'player' });
		expect(phaseOf(blind)).toEqual({ type: 'turn', drawsTaken: 1 });
		const withLocomotive = edit(blind, draft => {
			draft.faceUpTrainCards[0] = 'locomotive';
		});
		expect(rejection(withLocomotive, { type: 'draw-face-up', playerId: 'player', index: 0 })).toBeDefined();
		expect(play(withLocomotive, { type: 'draw-train-deck', playerId: 'player' }).currentPlayerIndex).toBe(1);

		const secondWild = edit(finishTicketSelection(createGame({ seed: 'second-blind-wild', botCount: 1 })), draft => {
			draft.trainDeck = ['locomotive', 'red'];
			draft.trainDiscard = [];
		});
		const ordinaryFirst = play(secondWild, { type: 'draw-train-deck', playerId: 'player' });
		expect(ordinaryFirst.players[0]!.hand.red).toBe(secondWild.players[0]!.hand.red + 1);
		const wildSecond = play(ordinaryFirst, { type: 'draw-train-deck', playerId: 'player' });
		expect(wildSecond.players[0]!.hand.locomotive).toBe(secondWild.players[0]!.hand.locomotive + 1);
		expect(wildSecond.currentPlayerIndex).toBe(1);
	});

	test('no train card can be drawn, face up or blind, once both piles are empty', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'no-train-draw', botCount: 1 })), draft => {
			draft.trainDeck = [];
			draft.trainDiscard = [];
			draft.faceUpTrainCards = ['red', 'blue', 'green', 'yellow', 'white'];
		});
		expect(rejection(state, { type: 'draw-face-up', playerId: 'player', index: 0 })).toBeDefined();
		expect(rejection(state, { type: 'draw-train-deck', playerId: 'player' })).toBeDefined();
		expect(rejection(state, { type: 'draw-destination-tickets', playerId: 'player' })).toBeUndefined();
	});

	test('the turn ends after one draw when no legal second train card exists', () => {
		const state = edit(finishTicketSelection(createGame({ seed: 'last-train-card', botCount: 1 })), draft => {
			draft.trainDeck = ['red'];
			draft.trainDiscard = [];
			draft.faceUpTrainCards = Array<TrainCard>(5).fill('locomotive');
		});
		const next = play(state, { type: 'draw-train-deck', playerId: 'player' });
		expect(next.currentPlayerIndex).toBe(1);
		expect(phaseOf(next)).toEqual({ type: 'turn', drawsTaken: 0 });
	});
});

describe('route payment', () => {
	test('locomotives pay only for the cards a colored or gray route is missing', () => {
		const colored = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.hand = handOf({ purple: 2, locomotive: 1 });
		});
		expect(claimDebugRoute(colored).trainDiscard.slice(-3).sort()).toEqual(['locomotive', 'purple', 'purple']);

		const gray = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.hand = handOf({ red: 1, locomotive: 1 });
		});
		const grayClaim = play(gray, {
			type: 'claim-route',
			playerId: 'player',
			routeId: 'las-vegas-los-angeles-gray',
			paymentColor: 'red',
		});
		expect(grayClaim.players[0]!.hand).toMatchObject({ red: 0, locomotive: 0 });
	});

	test('a player may spend extra locomotives on a route when asked, and the default spends as few as possible', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.hand = handOf({ purple: 3, locomotive: 2 });
		});
		expect(routePayments(state, 'player', DEBUG_ROUTE_ID)).toEqual([
			{ paymentColor: 'purple', cars: 3, locomotives: 0 },
		]);
		expect(routePayments(state, 'player', DEBUG_ROUTE_ID, undefined, { includeExtraLocomotives: true })).toEqual([
			{ paymentColor: 'purple', cars: 3, locomotives: 0 },
			{ paymentColor: 'purple', cars: 2, locomotives: 1 },
			{ paymentColor: 'purple', cars: 1, locomotives: 2 },
		]);
		const next = play(state, {
			type: 'claim-route',
			playerId: 'player',
			routeId: DEBUG_ROUTE_ID,
			paymentColor: 'purple',
			locomotives: 2,
		});
		expect(next.players[0]!.hand).toMatchObject({ purple: 2, locomotive: 0 });
		expect(claimDebugRoute(state).players[0]!.hand).toMatchObject({ purple: 0, locomotive: 2 });
	});

	test('routes of length 1 to 6 score 1, 2, 4, 7, 10 and 15, and may be paid in locomotives alone', () => {
		const routes = [
			['vancouver-seattle-gray-a', 'red', 1, 1],
			['las-vegas-los-angeles-gray', 'red', 2, 2],
			[DEBUG_ROUTE_ID, 'purple', 3, 4],
			['calgary-helena-gray', 'red', 4, 7],
			['portland-san-francisco-green-a', 'green', 5, 10],
			['seattle-helena-yellow', 'yellow', 6, 15],
		] as const;
		for (const [routeId, paymentColor, length, points] of routes) {
			const state = edit(createDebugClaimScenario(), draft => {
				draft.players[0]!.hand = handOf({ locomotive: length });
			});
			const next = play(state, { type: 'claim-route', playerId: 'player', routeId, paymentColor });
			expect(next.players[0]!.score).toBe(points);
			expect(next.players[0]!.hand.locomotive).toBe(0);
		}
	});

	test('double routes close with three players and take two different owners with four', () => {
		const players = (count: number) =>
			Array.from({ length: count }, (_, index) => ({
				id: `p${index}`,
				name: `Player ${index}`,
				color: PLAYER_COLORS[index]!,
				isBot: false,
			}));
		for (const count of [3, 4]) {
			const state = edit(firstTurn({ seed: `parallel-${count}`, players: players(count) }), draft => {
				draft.players[0]!.hand.purple = 3;
				draft.players[1]!.hand.yellow = 3;
			});
			const first = play(state, {
				type: 'claim-route',
				playerId: 'p0',
				routeId: DEBUG_ROUTE_ID,
				paymentColor: 'purple',
			});
			const second = rejection(first, {
				type: 'claim-route',
				playerId: 'p1',
				routeId: 'san-francisco-los-angeles-yellow-a',
				paymentColor: 'yellow',
			});
			expect(second === undefined).toBe(count === 4);
		}
	});

	test('a gray route cannot mix two ordinary colors', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.hand = handOf({ red: 1, blue: 1 });
		});
		expect(canClaimRoute(state, 'player', 'las-vegas-los-angeles-gray', 'red')).not.toBeNull();
	});

	test('an invalid or unaffordable locomotive count is rejected', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.hand = handOf({ red: 3, blue: 1, locomotive: 3 });
		});
		const claim = (paymentColor: 'red' | 'blue', locomotives: number) =>
			rejection(state, {
				type: 'claim-route',
				playerId: 'player',
				routeId: 'phoenix-santa-fe-gray',
				paymentColor,
				locomotives,
			});
		for (const error of [...[-1, 0.5, 4, Number.NaN, Infinity].map(count => claim('red', count)), claim('blue', 1)]) {
			expect(error).toBeDefined();
		}
	});
});

describe('final round and scoring', () => {
	test('the final round starts only when a player is down to 0, 1 or 2 trains', () => {
		for (const trainsRemaining of [0, 1, 2, 3]) {
			const state = edit(createDebugClaimScenario(), draft => {
				draft.players[0]!.trains = trainsRemaining + 3;
			});
			const next = claimDebugRoute(state);
			expect(next.players[0]!.trains).toBe(trainsRemaining);
			expect(next.finalRound !== null).toBe(trainsRemaining <= 2);
		}
	});

	test('every player, including the one who triggered it, gets exactly one last turn', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.players[0]!.trains = 5;
		});
		const trigger = claimDebugRoute(state);
		expect(trigger.finalRound).toEqual({ triggeredBy: 'player', turnsRemaining: 2 });
		expect(trigger.currentPlayerIndex).toBe(1);
		const afterBot = playBotTurns(trigger);
		expect(afterBot.currentPlayerIndex).toBe(0);
		expect(afterBot.finalRound).toEqual({ triggeredBy: 'player', turnsRemaining: 1 });
		const finalTurn = finishWithLocomotive(afterBot);
		expect(phaseOf(finalTurn).type).toBe('game-over');
		expect(finalTurn.finalRound?.turnsRemaining).toBe(0);
	});

	test('the longest path follows one continuous trail and never counts a branch twice', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.claimedRoutes = {
				[DEBUG_ROUTE_ID]: 'player',
				'los-angeles-phoenix-gray': 'player',
				'phoenix-santa-fe-gray': 'player',
				'phoenix-el-paso-gray': 'player',
			};
		});
		expect(calculateLongestPath(state, 'player')).toBe(9);
	});

	test('final scoring adds completed tickets, subtracts failed ones and awards 10 for the longest path', () => {
		const state = edit(createDebugFinalRoundScenario(), draft => {
			draft.claimedRoutes = { 'denver-santa-fe-gray': 'player', 'santa-fe-el-paso-gray': 'player' };
			draft.players[0]!.tickets = ['denver-el-paso', 'new-york-atlanta'];
			draft.players[0]!.score = 5;
			draft.players[1]!.tickets = [];
			draft.players[1]!.score = 0;
		});
		const next = finishWithLocomotive(state);
		expect(next.finalResults?.find(item => item.playerId === 'player')).toEqual({
			playerId: 'player',
			routePoints: 5,
			ticketPoints: -2,
			completedTickets: 1,
			longestPath: 4,
			longestRouteBonus: 10,
			bonuses: [],
			finalScore: 13,
			rank: 1,
		});
		expect(next.players[0]!.score).toBe(13);
		expect(phaseOf(next)).toEqual({ type: 'game-over', winnerIds: ['player'] });
	});

	test('players tied for the longest path all get the bonus, and tied winners share first place', () => {
		const state = edit(createDebugFinalRoundScenario(), draft => {
			draft.claimedRoutes = { [DEBUG_ROUTE_ID]: 'player', 'phoenix-santa-fe-gray': 'bot-1' };
			for (const player of draft.players) {
				player.tickets = [];
				player.score = 0;
			}
		});
		const next = finishWithLocomotive(state);
		expect(next.finalResults?.map(item => [item.playerId, item.longestRouteBonus, item.rank])).toEqual([
			['player', 10, 1],
			['bot-1', 10, 1],
		]);
		expect(phaseOf(next)).toEqual({ type: 'game-over', winnerIds: ['player', 'bot-1'] });
	});

	test('a tied score goes to the most completed tickets, then to the longest path', () => {
		const byTickets = finishWithLocomotive(
			edit(createDebugFinalRoundScenario(), draft => {
				draft.claimedRoutes = {
					'denver-santa-fe-gray': 'player',
					'santa-fe-el-paso-gray': 'player',
					'winnipeg-helena-blue': 'bot-1',
				};
				draft.players[0]!.tickets = ['denver-el-paso'];
				draft.players[0]!.score = 0;
				draft.players[1]!.tickets = [];
				draft.players[1]!.score = 4;
			}),
		);
		expect(byTickets.finalResults?.map(result => [result.playerId, result.finalScore])).toEqual([
			['player', 14],
			['bot-1', 14],
		]);
		expect(phaseOf(byTickets)).toEqual({ type: 'game-over', winnerIds: ['player'] });

		const byPath = finishWithLocomotive(
			edit(createDebugFinalRoundScenario(), draft => {
				draft.claimedRoutes = { 'vancouver-seattle-gray-a': 'player' };
				for (const player of draft.players) player.tickets = [];
				draft.players[0]!.score = 0;
				draft.players[1]!.score = 10;
			}),
		);
		expect(byPath.finalResults?.map(result => [result.playerId, result.finalScore])).toEqual([
			['player', 10],
			['bot-1', 10],
		]);
		expect(phaseOf(byPath)).toEqual({ type: 'game-over', winnerIds: ['player'] });
	});
});

describe('untrusted commands', () => {
	test('a parsed command keeps only known fields and always carries the authenticated player', () => {
		expect(
			validateCommand('usa', 'player', {
				type: 'claim-route',
				playerId: 'bot-1',
				routeId: DEBUG_ROUTE_ID,
				paymentColor: 'purple',
				locomotives: 1,
				options: { stockCompany: 'reading-railroad' },
				extra: 'ignored',
			}),
		).toEqual({
			type: 'claim-route',
			playerId: 'player',
			routeId: DEBUG_ROUTE_ID,
			paymentColor: 'purple',
			locomotives: 1,
			options: {},
		});
		expect(
			validateCommand('usa', 'player', { type: 'keep-opening-tickets', playerId: 'bot-1', ticketIds: ['a'] }),
		).toEqual({
			type: 'keep-opening-tickets',
			playerId: 'player',
			ticketIds: ['a'],
		});
	});

	test('malformed or out-of-range commands are refused before they reach the rules', () => {
		const bad = [
			null,
			{ type: 'teleport' },
			{ type: 'draw-face-up', index: 99 },
			{ type: 'draw-face-up', index: 1.5 },
			{ type: 'claim-route', routeId: DEBUG_ROUTE_ID, paymentColor: 'gray' },
			{ type: 'claim-route', routeId: DEBUG_ROUTE_ID, paymentColor: 'purple', locomotives: 99 },
			{ type: 'keep-tickets', ticketIds: Array(17).fill('a') },
			{ type: 'build-station', cityId: 'paris', paymentColor: 'red', locomotives: 0 },
		];
		for (const raw of bad) expect(() => validateCommand('usa', 'player', raw)).toThrow();
		expect(() =>
			validateCommand('europe', 'player', {
				type: 'build-station',
				cityId: 'paris',
				paymentColor: 'red',
				locomotives: 0,
			}),
		).not.toThrow();
	});
});

test('a game replays exactly from its own history', () => {
	const options = { seed: 'replay', humanName: 'Replay player', botCount: 1 } as const;
	let state = finishTicketSelection(createGame(options));
	state = play(state, { type: 'draw-train-deck', playerId: 'player' });
	state = playBotTurns(play(state, { type: 'draw-train-deck', playerId: 'player' }));
	expect(replayHistory(options, state.history)).toEqual(state);
});

test('bots choose only legal moves once both train piles are empty, whatever the market shows', () => {
	for (const locomotive of [false, true]) {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.currentPlayerIndex = 1;
			draft.players[1]!.hand = handOf({});
			draft.trainDeck = [];
			draft.trainDiscard = [];
			draft.faceUpTrainCards = ['red', 'blue', 'green', 'yellow', locomotive ? 'locomotive' : 'white'];
		});
		const cmd = chooseBotCommand(state)!;
		expect(cmd.type).toBe('draw-destination-tickets');
		expect(playBotTurns(play(state, cmd)).currentPlayerIndex).toBe(0);
	}
});

test('a rejected command leaves the state untouched', () => {
	const state = createDebugClaimScenario();
	const result = step(state, { type: 'claim-route', playerId: 'player', routeId: DEBUG_ROUTE_ID, paymentColor: 'red' });
	expect(result.ok).toBe(false);
	expect(state).toEqual(createDebugClaimScenario());
});
