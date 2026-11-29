import { describe, expect, test } from 'bun:test';
import { createGame, phaseOf } from './engine';
import { createDebugFinalScenario, createDebugMidGame, createDebugTicketScenario } from './scenarios';
import type { GameState } from './state';
import { keepOpening } from './testing';
import { viewFor } from './view';

function secretsOf(state: GameState, ownerId: string): string[] {
	const owner = state.players.find(player => player.id === ownerId)!;
	const top = state.stack.at(-1)!;
	return [
		...owner.tickets,
		...(state.openingTicketOffers[ownerId] ?? []),
		...(top.t === 'wait-ticket-selection' && top.playerId === ownerId ? top.ticketIds : []),
	];
}

function leaks(state: GameState, viewerId: string): string[] {
	const text = JSON.stringify(viewFor(state, viewerId));
	const others = state.players.filter(player => player.id !== viewerId);
	return [
		...others.flatMap(other => secretsOf(state, other.id)).filter(ticketId => text.includes(`"${ticketId}"`)),
		...(text.includes(state.seed) ? ['seed'] : []),
		...['"rng"', '"trainDeck"', '"trainDiscard"', '"destinationDeck"', '"history"'].filter(key => text.includes(key)),
	];
}

describe('player views', () => {
	test('a view holds the viewer’s own hand, tickets and offers, and only counts for everyone else', () => {
		const opening = createGame({
			seed: 'view-opening',
			players: [
				{ id: 'a', name: 'Ada', color: 'red', isBot: false },
				{ id: 'b', name: 'Bea', color: 'blue', isBot: false },
			],
		});
		const view = viewFor(opening, 'a');
		expect(view.self).toMatchObject({
			id: 'a',
			hand: opening.players[0]!.hand,
			openingOffer: opening.openingTicketOffers.a,
		});
		expect(view.openingPendingPlayerIds).toEqual(['a', 'b']);
		expect(view.players[1]).toMatchObject({ id: 'b', handCount: 4, ticketCount: 0 });
		expect('hand' in view.players[1]!).toBe(false);
		expect(leaks(opening, 'a')).toEqual([]);

		const drawn = createDebugTicketScenario();
		const chooser = viewFor(drawn, 'player');
		const rival = viewFor(drawn, 'bot-1');
		const phase = phaseOf(drawn);
		if (phase.type !== 'ticket-selection') throw new Error('expected a ticket offer');
		expect(chooser.self!.ticketOffer).toEqual(phase.ticketIds);
		expect(rival.self!.ticketOffer).toBeNull();
		expect(rival.phase).toEqual({ type: 'ticket-selection', playerId: 'player', ticketOfferCount: 3, minimum: 1 });
		expect(leaks(drawn, 'bot-1')).toEqual([]);
	});

	test('no view of any map leaks the seed, a deck order, the history or another player’s tickets', () => {
		for (const mapId of ['usa', 'pennsylvania', 'europe', 'the-heart-of-africa', 'india', 'japan']) {
			const state = createDebugMidGame(mapId, 2, 10);
			for (const player of state.players) expect(leaks(state, player.id)).toEqual([]);
			expect(JSON.stringify(viewFor(state, null))).not.toContain('"self":{');
		}
	});

	test('kept ticket ids reach only their owner, and every ticket is revealed once the game is over', () => {
		const state = keepOpening(createGame({ seed: 'view-keep', botCount: 1 }), 'player');
		const kept = state.events.find(event => event.type === 'keep-tickets')!;
		expect(viewFor(state, 'bot-1').events).toContainEqual({
			type: 'keep-tickets',
			playerId: 'player',
			turnNumber: 1,
			count: 2,
		});
		expect(viewFor(state, 'player').events).toContainEqual(kept);

		const over = createDebugFinalScenario();
		expect(phaseOf(over).type).toBe('game-over');
		expect(viewFor(over, 'bot-1').players.find(player => player.id === 'player')!.tickets).toEqual(
			over.players[0]!.tickets,
		);
	});

	test('the legal hints come from the rules for the viewer', () => {
		const state = createDebugTicketScenario();
		expect(viewFor(state, 'player').legal).toEqual({
			canDrawTrainCards: false,
			canDrawFaceUpIndices: [],
			canDrawTickets: false,
			mustPass: false,
		});
		const turn = createDebugMidGame('usa', 2, 4);
		const hints = viewFor(turn, turn.players[0]!.id).legal;
		expect(hints.canDrawTrainCards).toBe(true);
		expect(hints.canDrawFaceUpIndices.length).toBeGreaterThan(0);
		expect(viewFor(turn, turn.players[1]!.id).legal.canDrawTrainCards).toBe(false);
	});
});
