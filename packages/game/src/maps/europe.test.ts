import { expect, test } from 'bun:test';
import { createGame } from '../engine';
import { keepOpening, play, rejection } from '../testing';
import { getGameMap } from '.';

test('each Europe player is dealt one long and three regular tickets, keeps at least two, and unkept long tickets leave the game', () => {
	const map = getGameMap('europe');
	const state = createGame({ mapId: 'europe', seed: 'europe-opening', botCount: 4 });
	for (const offer of Object.values(state.openingTicketOffers)) {
		expect(offer.map(id => Boolean(map.ticket(id)!.long))).toEqual([true, false, false, false]);
	}
	expect(state.destinationDeck).toHaveLength(40 - 15);

	const offer = state.openingTicketOffers.player!;
	expect(rejection(state, { type: 'keep-opening-tickets', playerId: 'player', ticketIds: [offer[0]!] })).toBeDefined();
	const kept = play(state, { type: 'keep-opening-tickets', playerId: 'player', ticketIds: offer.slice(2) });
	expect(kept.destinationDeck.slice(0, 1)).toEqual([offer[1]!]);
	expect(kept.destinationDeck).not.toContain(offer[0]);
	expect(keepOpening(state, 'player').players[0]!.tickets).toEqual(offer.slice(0, 2));
});
