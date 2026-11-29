import { describe, expect, test } from 'bun:test';
import {
	GAME_MAPS,
	createRng,
	emptyHand,
	getGameMap,
	handCards,
	handSize,
	optionsFor,
	parseSave,
	type Command,
	type GameState,
	type Save,
} from '@repo/game';
import { formatCommandExpr, parseCommandExpr } from './commands';
import { GameHost } from './host';
import { scriptedChoice } from './runner';

function parse(state: GameState, expr: string, playerId = 'p1'): Command {
	const result = parseCommandExpr(state, playerId, expr);
	if (!result.ok) throw new Error(`${expr}: ${result.error}`);
	return result.command;
}

describe('command expressions', () => {
	test('every legal option on every map has an expression that parses back to the same command', () => {
		for (const map of GAME_MAPS) {
			const host = GameHost.create({ mapId: map.id, seed: `round-trip-${map.id}`, players: 2, bots: 2 });
			const seen = new Set<string>();
			for (let moves = 0; !host.isOver() && moves < 400; moves += 1) {
				// Every fourth position keeps the sweep fast while still reaching tunnels, stations, shares and terrain.
				if (moves % 4 === 0 || host.state.stack.at(-1)?.t === 'wait-tunnel')
					for (const playerId of host.playersToAct()) {
						for (const option of optionsFor(host.state, playerId)) {
							seen.add(option.command.type);
							const expr = formatCommandExpr(option.command);
							expect({ expr, command: parse(host.state, expr, playerId) }).toEqual({ expr, command: option.command });
						}
					}
				host.stepBot();
			}
			expect(seen.has('claim-route')).toBe(true);
		}
	});

	test('keep means opening tickets during the opening and drawn tickets during a ticket selection', () => {
		const host = GameHost.create({ mapId: 'usa', seed: 'keep', players: 2 });
		const opening = host.state.openingTicketOffers.p1!;
		expect(parse(host.state, `keep ${opening[0]},${opening[1]}`)).toEqual({
			type: 'keep-opening-tickets',
			playerId: 'p1',
			ticketIds: [opening[0]!, opening[1]!],
		});
		expect(parse(host.state, 'keep all')).toEqual({ type: 'keep-opening-tickets', playerId: 'p1', ticketIds: opening });
		expect(host.execute('p1', 'keep all').ok).toBe(true);
		expect(host.execute('p2', 'keep all').ok).toBe(true);
		expect(host.execute('p1', 'tickets').ok).toBe(true);
		const top = host.state.stack.at(-1)!;
		if (top.t !== 'wait-ticket-selection') throw new Error('expected a ticket selection');
		expect(parse(host.state, `keep:${top.ticketIds[0]}`)).toEqual({
			type: 'keep-tickets',
			playerId: 'p1',
			ticketIds: [top.ticketIds[0]!],
		});
	});

	test('short forms, colon forms and raw JSON map onto the same engine commands', () => {
		const state = GameHost.create({ mapId: 'europe', seed: 'forms', players: 2 }).state;
		const colored = getGameMap('europe').routes.find(route => route.color !== 'gray')!;
		expect(parse(state, 'draw:face-up:2')).toEqual(parse(state, 'draw 2'));
		expect(parse(state, 'draw:deck')).toEqual({ type: 'draw-train-deck', playerId: 'p1' });
		expect(parse(state, `claim ${colored.id}`)).toEqual({
			type: 'claim-route',
			playerId: 'p1',
			routeId: colored.id,
			paymentColor: colored.color as Exclude<typeof colored.color, 'gray'>,
		});
		expect(parse(state, 'station wien red 1')).toEqual({
			type: 'build-station',
			playerId: 'p1',
			cityId: 'wien',
			paymentColor: 'red',
			locomotives: 1,
		});
		expect(parse(state, 'tunnel abandon')).toEqual({ type: 'abandon-tunnel', playerId: 'p1' });
	});

	test('raw commands always act for the caller, whatever player id the JSON names', () => {
		const state = GameHost.create({ mapId: 'usa', seed: 'raw', players: 2 }).state;
		expect(parse(state, 'raw {"type":"draw-train-deck","playerId":"p2","extra":1}')).toEqual({
			type: 'draw-train-deck',
			playerId: 'p1',
		});
	});

	test('malformed expressions are rejected with a reason', () => {
		const state = GameHost.create({ mapId: 'pennsylvania', seed: 'bad', players: 2 }).state;
		const gray = getGameMap('pennsylvania').routes.find(route => route.color === 'gray')!;
		const colored = getGameMap('pennsylvania').routes.find(route => route.color !== 'gray')!;
		for (const expr of [
			'',
			'fly away',
			'draw',
			'draw 2x',
			'draw face-up',
			'tickets now',
			'keep',
			'claim',
			'claim nowhere red',
			`claim ${gray.id}`,
			`claim ${colored.id} mauve`,
			`claim ${colored.id} ${colored.color} 1 2`,
			`claim ${colored.id} ${colored.color} --stock`,
			`claim ${colored.id} ${colored.color} --stock nowhere-railroad`,
			`claim ${colored.id} ${colored.color} --fast`,
			'station nowhere red',
			'tunnel dig',
			'terrain sky',
			'pass now',
			'raw {not json',
			'raw {"type":"teleport"}',
		]) {
			const result = parseCommandExpr(state, 'p1', expr);
			expect({ expr, ok: result.ok }).toEqual({ expr, ok: false });
			if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
		}
	});
});

describe('GameHost', () => {
	test("a viewer's state packet is unchanged when only hidden information changes", () => {
		const host = GameHost.create({ mapId: 'europe', seed: 'hidden', players: 3, bots: 2 });
		expect(host.execute('p1', 'keep all').ok).toBe(true);
		host.stepBots();
		const save = host.save();
		const altered: Save = structuredClone(save);
		const state = altered.state;
		const rival = state.players[1]!;
		// Deal the rival different cards from the deck and different tickets from the destination deck, reorder both
		// decks and move the generator: every count stays, so the save still parses.
		const size = handSize(rival.hand);
		const oldHand = handCards(rival.hand);
		rival.hand = emptyHand();
		for (const card of state.trainDeck.slice(0, size)) rival.hand[card] += 1;
		state.trainDeck = [...state.trainDeck.slice(size), ...oldHand].reverse();
		const ticketCount = rival.tickets.length;
		const oldTickets = rival.tickets;
		rival.tickets = state.destinationDeck.slice(0, ticketCount);
		state.destinationDeck = [...state.destinationDeck.slice(ticketCount), ...oldTickets].reverse();
		state.rng.state = (state.rng.state + 1) >>> 0;
		state.seed = 'another-seed';
		expect(rival.tickets).not.toEqual(oldTickets);
		expect(handCards(rival.hand)).not.toEqual(oldHand);

		const packetOf = (value: Save) => GameHost.resume(JSON.parse(JSON.stringify(value))).getStatePacket('p1');
		expect(packetOf(altered).packet).toEqual(packetOf(save).packet);
		expect(packetOf(altered).text).toBe(packetOf(save).text);
	});

	test('a game played through expressions and bots has no violations, replays exactly and resumes from its save', () => {
		for (const mapId of ['europe', 'the-heart-of-africa']) {
			const host = GameHost.create({ mapId, seed: `full-${mapId}`, players: 3, bots: 2 });
			const rng = createRng(`full-${mapId}`);
			let resumeAt: { steps: number; save: string } | undefined;
			while (!host.isOver()) {
				if (host.steps > 3000) throw new Error(`${mapId} did not finish`);
				if (!resumeAt && host.steps >= 60) resumeAt = { steps: host.steps, save: JSON.stringify(host.save()) };
				if (host.stepBot()) continue;
				const choice = scriptedChoice(optionsFor(host.state, 'p1'), rng)!;
				const result = host.execute('p1', formatCommandExpr(choice.command));
				if (!result.ok) throw new Error(`${mapId}: ${result.error}`);
			}
			expect({ mapId, failures: host.failures }).toEqual({ mapId, failures: [] });
			expect(host.state.finalResults).toHaveLength(3);
			expect(host.verifyReplay()).toEqual({
				ok: true,
				steps: host.steps,
				matches: true,
				saveParses: true,
				problems: [],
			});

			const resumed = GameHost.resume(parseSave(JSON.parse(resumeAt!.save)));
			for (const step of host.recording.steps.slice(resumeAt!.steps)) {
				const result = resumed.execute(step.command.playerId, formatCommandExpr(step.command));
				if (!result.ok) throw new Error(`${mapId} resumed step ${step.index}: ${result.error}`);
			}
			expect(resumed.state).toEqual(host.state);
			expect(resumed.verifyReplay().ok).toBe(true);
		}
	});
});
