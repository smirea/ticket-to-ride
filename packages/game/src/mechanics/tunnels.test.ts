import { describe, expect, test } from 'bun:test';
import { chooseBotCommand } from '../bots';
import { createGame, phaseOf } from '../engine';
import type { TrainCard, TrainHand } from '../ids';
import { violations } from '../invariants';
import { optionsFor } from '../options';
import { setHand } from '../scenarios';
import type { GameState } from '../state';
import { edit, handOf, keepOpening, play, rejection } from '../testing';

function europeTurn(): GameState {
	const state = createGame({ mapId: 'europe', seed: 'tunnels', botCount: 1 });
	return keepOpening(keepOpening(state, 'player'), 'bot-1');
}

// Cards are drawn from the end of the deck, so `reveal` lists the next cards in draw order.
function withTable(hand: Partial<TrainHand>, reveal: TrainCard[]): GameState {
	return edit(europeTurn(), draft => {
		draft.players[0]!.hand = handOf(hand);
		draft.trainDeck = [...draft.trainDeck.filter((_, index) => index > 10), ...[...reveal].reverse()];
		draft.trainDiscard = [];
	});
}

const claimZurichVenezia = (state: GameState, locomotives?: number) =>
	play(state, {
		type: 'claim-route',
		playerId: 'player',
		routeId: 'zurich-venezia-1',
		paymentColor: 'green',
		...(locomotives === undefined ? {} : { locomotives }),
	});

describe('tunnels', () => {
	test('a tunnel with no matching reveal is claimed at once and the revealed cards are discarded', () => {
		const next = claimZurichVenezia(withTable({ green: 2 }, ['red', 'blue', 'white']));
		expect(next.claimedRoutes['zurich-venezia-1']).toBe('player');
		expect(next.players[0]!.hand.green).toBe(0);
		expect(next.players[0]!.score).toBe(2);
		expect([...next.trainDiscard].sort()).toEqual(['blue', 'green', 'green', 'red', 'white']);
		expect(next.currentPlayerIndex).toBe(1);
	});

	test('matching colors and locomotives raise the price, payable with locomotives', () => {
		const deferred = claimZurichVenezia(withTable({ green: 3, locomotive: 2 }, ['green', 'locomotive', 'yellow']));
		expect(phaseOf(deferred)).toMatchObject({
			type: 'mechanic',
			frame: { t: 'wait-tunnel', extra: 2, revealed: ['green', 'locomotive', 'yellow'] },
		});
		expect(deferred.claimedRoutes['zurich-venezia-1']).toBeUndefined();
		expect(deferred.currentPlayerIndex).toBe(0);
		expect(rejection(deferred, { type: 'draw-train-deck', playerId: 'player' })).toBeDefined();

		const paid = play(deferred, { type: 'pay-tunnel', playerId: 'player', locomotives: 1 });
		expect(paid.claimedRoutes['zurich-venezia-1']).toBe('player');
		expect(paid.players[0]!.hand).toMatchObject({ green: 0, locomotive: 1 });
		expect(paid.trainDiscard.filter(card => card === 'green')).toHaveLength(4);
		expect(phaseOf(paid)).toEqual({ type: 'turn', drawsTaken: 0 });
		expect(paid.currentPlayerIndex).toBe(1);
	});

	test('a player who cannot pay the tunnel may only give up, taking the cards back', () => {
		const deferred = claimZurichVenezia(withTable({ green: 2 }, ['green', 'green', 'red']));
		expect(rejection(deferred, { type: 'pay-tunnel', playerId: 'player', locomotives: 0 })).toBeDefined();
		const asBot = edit(deferred, draft => {
			for (const player of draft.players) player.isBot = true;
		});
		expect(chooseBotCommand(asBot)).toEqual({ type: 'abandon-tunnel', playerId: 'player' });
		expect(optionsFor(deferred, 'player').map(option => option.command)).toEqual([
			{ type: 'abandon-tunnel', playerId: 'player' },
		]);
		const abandoned = play(deferred, { type: 'abandon-tunnel', playerId: 'player' });
		expect(abandoned.claimedRoutes['zurich-venezia-1']).toBeUndefined();
		expect(abandoned.players[0]!.hand.green).toBe(2);
		expect([...abandoned.trainDiscard].sort()).toEqual(['green', 'green', 'red']);
		expect(abandoned.currentPlayerIndex).toBe(1);
	});

	test('a tunnel paid with locomotives only is matched by locomotives only', () => {
		const deferred = claimZurichVenezia(withTable({ locomotive: 3 }, ['green', 'green', 'locomotive']), 2);
		expect(phaseOf(deferred)).toMatchObject({ type: 'mechanic', frame: { t: 'wait-tunnel', extra: 1 } });
		expect(rejection(deferred, { type: 'pay-tunnel', playerId: 'player', locomotives: 0 })).toBeDefined();
		expect(play(deferred, { type: 'pay-tunnel', playerId: 'player', locomotives: 1 }).players[0]!.hand.locomotive).toBe(
			0,
		);
	});

	test('revealed tunnel cards stay accounted for while the claimer decides', () => {
		const state = edit(europeTurn(), draft => {
			setHand(draft, 'player', { green: 3, locomotive: 2 });
			const green = draft.trainDeck.lastIndexOf('green');
			draft.trainDeck.push(...draft.trainDeck.splice(green, 1));
		});
		const deferred = claimZurichVenezia(state);
		expect(phaseOf(deferred).type).toBe('mechanic');
		expect(violations(deferred)).toEqual([]);
		expect(violations(play(deferred, { type: 'abandon-tunnel', playerId: 'player' }))).toEqual([]);
	});

	test('an 8-space route scores 21', () => {
		const next = play(withTable({ black: 8 }, ['red', 'red', 'red']), {
			type: 'claim-route',
			playerId: 'player',
			routeId: 'stockholm-petrograd-1',
			paymentColor: 'black',
		});
		expect(next.players[0]!.score).toBe(21);
		expect(next.players[0]!.trains).toBe(37);
	});
});
