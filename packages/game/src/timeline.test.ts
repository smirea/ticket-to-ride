import { describe, expect, test } from 'bun:test';
import { step } from './engine';
import { createDebugClaimScenario } from './scenarios';
import type { Command, GameState } from './state';
import { edit, firstTurn } from './testing';
import { projectCuesForViewer, type AnimationCue } from './timeline';

function cuesOf(state: GameState, cmd: Command): AnimationCue[] {
	const result = step(state, cmd);
	if (!result.ok) throw new Error(result.error);
	return result.cues;
}

describe('animation cues', () => {
	test('a blind draw shows its card only to the player who drew it', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.trainDeck.push('orange');
		});
		const cues = cuesOf(state, { type: 'draw-train-deck', playerId: 'player' });
		expect(cues).toContainEqual({ cue: 'card-drawn', playerId: 'player', source: 'deck', private: { card: 'orange' } });
		expect(projectCuesForViewer(cues, 'player')).toContainEqual(
			expect.objectContaining({ private: { card: 'orange' } }),
		);
		expect(projectCuesForViewer(cues, 'bot-1')).toContainEqual({
			cue: 'card-drawn',
			playerId: 'player',
			source: 'deck',
		});
		expect(JSON.stringify(projectCuesForViewer(cues, 'bot-1'))).not.toContain('orange');
	});

	test('a claim is shown to everyone, and the ticket it completes only to its owner', () => {
		const ready = edit(firstTurn({ seed: 'cue-ticket', botCount: 1 }), draft => {
			draft.players[0]!.tickets = ['denver-el-paso'];
			draft.claimedRoutes['denver-santa-fe-gray'] = 'player';
			draft.players[0]!.hand.red = 2;
		});
		const cues = cuesOf(ready, {
			type: 'claim-route',
			playerId: 'player',
			routeId: 'santa-fe-el-paso-gray',
			paymentColor: 'red',
		});
		const order = cues.map(cue => cue.cue);
		expect(order.indexOf('route-claimed')).toBeLessThan(order.indexOf('ticket-completed'));
		expect(order.at(-1)).toBe('turn-start');
		expect(projectCuesForViewer(cues, 'player')).toContainEqual(
			expect.objectContaining({ cue: 'ticket-completed', ticketId: 'denver-el-paso' }),
		);
		const rival = projectCuesForViewer(cues, 'bot-1');
		expect(rival.some(cue => cue.cue === 'ticket-completed')).toBe(false);
		expect(rival).toContainEqual(expect.objectContaining({ cue: 'route-claimed', routeId: 'santa-fe-el-paso-gray' }));
	});

	test('kept and drawn ticket ids reach only their owner', () => {
		const state = createDebugClaimScenario();
		const drawn = step(state, { type: 'draw-destination-tickets', playerId: 'player' });
		if (!drawn.ok) throw new Error(drawn.error);
		const offered = drawn.cues.find(cue => cue.cue === 'tickets-drawn')!;
		expect(offered).toMatchObject({ playerId: 'player', count: 3, private: { ticketIds: expect.any(Array) } });
		expect(projectCuesForViewer(drawn.cues, 'bot-1').find(cue => cue.cue === 'tickets-drawn')).toEqual({
			cue: 'tickets-drawn',
			playerId: 'player',
			count: 3,
		});
		const top = drawn.state.stack.at(-1)!;
		const kept = cuesOf(drawn.state, {
			type: 'keep-tickets',
			playerId: 'player',
			ticketIds: top.t === 'wait-ticket-selection' ? [top.ticketIds[0]!] : [],
		});
		expect(projectCuesForViewer(kept, 'bot-1').find(cue => cue.cue === 'tickets-kept')).toEqual({
			cue: 'tickets-kept',
			playerId: 'player',
			count: 1,
		});
	});

	test('a market of three locomotives is shown as a reset before the new market', () => {
		const state = edit(createDebugClaimScenario(), draft => {
			draft.faceUpTrainCards = ['red', 'locomotive', 'locomotive', 'blue', 'green'];
			draft.trainDeck = ['white', 'black', 'yellow', 'orange', 'purple', 'locomotive'];
		});
		const order = cuesOf(state, { type: 'draw-face-up', playerId: 'player', index: 0 }).map(cue => cue.cue);
		expect(order).toEqual(['card-drawn', 'market-reset', 'market-changed']);
	});
});
