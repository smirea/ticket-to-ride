import { expect, test } from 'bun:test';
import { createGame } from './engine';
import { violations } from './invariants';
import { createDebugMidGame } from './scenarios';
import { edit } from './testing';

test('a dealt game and a game in progress conserve every card, ticket and train', () => {
	expect(violations(createGame({ seed: 'sound', botCount: 4 }))).toEqual([]);
	expect(violations(createDebugMidGame('europe', 3, 20))).toEqual([]);
});

test('a duplicated card, a lost ticket, a misplaced train or an overfull double route is reported', () => {
	const state = createDebugMidGame('usa', 2, 10);
	const report = (recipe: Parameters<typeof edit>[1]) => violations(edit(state, recipe)).join('\n');
	expect(
		report(draft => {
			draft.players[0]!.hand.red += 1;
		}),
	).toContain('Train card conservation failed for red');
	expect(
		report(draft => {
			draft.destinationDeck.pop();
		}),
	).toContain('left the game');
	expect(
		report(draft => {
			draft.destinationDeck.push(draft.players[0]!.tickets[0]!);
		}),
	).toContain('is in both');
	expect(
		report(draft => {
			draft.players[1]!.trains -= 2;
		}),
	).toContain('Train piece conservation failed');
	expect(
		report(draft => {
			draft.claimedRoutes['san-francisco-los-angeles-purple-b'] = 'player';
			draft.claimedRoutes['san-francisco-los-angeles-yellow-a'] = 'bot-1';
		}),
	).toContain('Parallel group');
});
