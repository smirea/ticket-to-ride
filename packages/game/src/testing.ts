import { produce, type Draft } from 'immer';
import { createGame, step, type CreateGameOptions } from './engine';
import { TRAIN_CARDS, type PlayerId, type TrainHand } from './ids';
import type { Command, GameState } from './state';

// Helpers for rule tests. Tests edit states freely to set up a position, so these states may break conservation.

export function edit(state: GameState, recipe: (draft: Draft<GameState>) => void): GameState {
	return produce(state, recipe);
}

export function play(state: GameState, cmd: Command): GameState {
	const result = step(state, cmd);
	if (!result.ok) throw new Error(`${cmd.type} was rejected: ${result.error}`);
	return result.state;
}

export function rejection(state: GameState, cmd: Command): string | undefined {
	const result = step(state, cmd);
	return result.ok ? undefined : result.error;
}

export function keepOpening(state: GameState, playerId: PlayerId, count = 2): GameState {
	return play(state, {
		type: 'keep-opening-tickets',
		playerId,
		ticketIds: state.openingTicketOffers[playerId]!.slice(0, count),
	});
}

// Skips the opening: nobody holds tickets and the first player is to move.
export function firstTurn(options: CreateGameOptions): GameState {
	return edit(createGame(options), draft => {
		draft.openingTicketOffers = {};
		draft.stack = [{ t: 'wait-turn' }];
		draft.currentPlayerIndex = 0;
	});
}

export function handOf(cards: Partial<TrainHand>): TrainHand {
	return { ...Object.fromEntries(TRAIN_CARDS.map(card => [card, 0])), ...cards } as TrainHand;
}

export function replayHistory(options: CreateGameOptions, history: readonly Command[]): GameState {
	return history.reduce(play, createGame(options));
}
