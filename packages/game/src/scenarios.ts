import { produce } from 'immer';
import { chooseBotCommand, playBotTurns } from './bots';
import { createGame, step } from './engine';
import { TRAIN_CARDS, type MapId, type PlayerId, type TrainHand } from './ids';
import { isGameOver, openingTicketMinimum, playerById, topFrame } from './rules';
import type { Command, GameState } from './state';

export const DEBUG_ROUTE_ID = 'san-francisco-los-angeles-purple-b';

function play(state: GameState, cmd: Command): GameState {
	const result = step(state, cmd);
	if (!result.ok) throw new Error(`Scenario step ${cmd.type} was rejected: ${result.error}`);
	return result.state;
}

/**
 * Gives a player exactly `hand`, returning their cards to the bottom of the train deck and taking the wanted ones
 * from the deck or the discards, so every card stays accounted for.
 */
export function setHand(draft: GameState, playerId: PlayerId, hand: Partial<TrainHand>): void {
	const player = playerById(draft, playerId);
	if (!player) throw new Error(`Unknown player ${playerId}.`);
	for (const card of TRAIN_CARDS) {
		for (let count = 0; count < player.hand[card]; count += 1) draft.trainDeck.unshift(card);
		player.hand[card] = 0;
	}
	for (const card of TRAIN_CARDS) {
		for (let count = 0; count < (hand[card] ?? 0); count += 1) {
			const pile = draft.trainDeck.includes(card) ? draft.trainDeck : draft.trainDiscard;
			const index = pile.lastIndexOf(card);
			if (index < 0) throw new Error(`No ${card} card is left to give ${playerId}.`);
			pile.splice(index, 1);
			player.hand[card] += 1;
		}
	}
}

// The first player's turn on the classic map, holding three purple cards for San Francisco–Los Angeles.
export function createDebugClaimScenario(): GameState {
	let state = playBotTurns(createGame({ seed: 'debug-claim', humanName: 'Debug Player', botCount: 1 }));
	const offer = state.openingTicketOffers.player ?? [];
	state = play(state, {
		type: 'keep-opening-tickets',
		playerId: 'player',
		ticketIds: offer.slice(0, openingTicketMinimum(state, offer)),
	});
	state = playBotTurns(state);
	return produce(state, draft => {
		setHand(draft, 'player', { purple: 3 });
		if (topFrame(draft)?.t !== 'wait-turn' || draft.currentPlayerIndex !== 0) {
			draft.stack = [{ t: 'wait-turn' }];
			draft.currentPlayerIndex = 0;
		}
		draft.events.push({
			type: 'note',
			text: 'Debug scenario: claim San Francisco–Los Angeles with three purple cards.',
		});
	});
}

// Bots play every seat for `turns` turns, then the first player takes over at the start of their turn.
export function createDebugMidGame(mapId: MapId, players: number, turns = 40, seed = `debug-${mapId}`): GameState {
	let state = produce(createGame({ mapId, seed, botCount: players - 1 }), draft => {
		draft.players[0]!.isBot = true;
	});
	while (
		!isGameOver(state) &&
		(state.turnNumber <= turns || state.currentPlayerIndex !== 0 || topFrame(state)?.t !== 'wait-turn')
	) {
		const cmd = chooseBotCommand(state);
		if (!cmd) break;
		state = play(state, cmd);
	}
	return produce(state, draft => {
		draft.players[0]!.isBot = false;
	});
}

export function createDebugTicketScenario(): GameState {
	return play(createDebugClaimScenario(), { type: 'draw-destination-tickets', playerId: 'player' });
}

export function createDebugFinalRoundScenario(): GameState {
	return produce(createDebugClaimScenario(), draft => {
		draft.finalRound = { triggeredBy: draft.players[1]!.id, turnsRemaining: 1 };
		draft.events.push({ type: 'note', text: 'Debug scenario: the next completed turn ends the game.' });
	});
}

export function createDebugFinalScenario(): GameState {
	return play(createDebugFinalRoundScenario(), {
		type: 'claim-route',
		playerId: 'player',
		routeId: DEBUG_ROUTE_ID,
		paymentColor: 'purple',
	});
}
