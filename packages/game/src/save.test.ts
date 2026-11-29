import { describe, expect, test } from 'bun:test';
import { GAME_MAPS } from './maps';
import { parseSave, toSave } from './save';
import { createDebugMidGame } from './scenarios';
import type { Save } from './state';

// Loosely typed so a test can break any part of a save.
type Json = any;

const midGames = Object.fromEntries(GAME_MAPS.map(map => [map.id, toSave(createDebugMidGame(map.id, 2, 12))]));

function corrupted(save: Save, breakIt: (raw: Json) => void): Json {
	const raw = JSON.parse(JSON.stringify(save));
	breakIt(raw);
	return raw;
}

const refuses = (save: Save, breakIt: (raw: Json) => void) =>
	expect(() => parseSave(corrupted(save, breakIt))).toThrow();

describe('saves', () => {
	test('a sound save of every map round-trips through JSON unchanged', () => {
		for (const save of Object.values(midGames)) {
			expect(parseSave(JSON.parse(JSON.stringify(save)))).toEqual(save);
		}
	});

	test('a save of another version, an unknown map, or with missing or unknown fields is refused', () => {
		const save = midGames.usa!;
		refuses(save, raw => (raw.version = 5));
		refuses(save, raw => (raw.state.version = 5));
		refuses(save, raw => (raw.state.mapId = 'atlantis'));
		refuses(save, raw => delete raw.state.trainDeck);
		refuses(save, raw => (raw.state.cheat = true));
		refuses(save, raw => (raw.state.players[0].extra = 1));
		refuses(save, raw => (raw.state.seed = ''));
		refuses(save, raw => (raw.state.rng.state = -1));
		refuses(save, raw => (raw.state.currentPlayerIndex = 7));
		expect(() => parseSave(null)).toThrow();
		expect(() => parseSave('{}')).toThrow();
	});

	test('a save naming an unknown ticket, route, card or player is refused', () => {
		const save = midGames.usa!;
		refuses(save, raw => (raw.state.players[0].tickets[0] = 'atlantis-eldorado'));
		refuses(save, raw => (raw.state.claimedRoutes['atlantis-eldorado'] = raw.state.players[0].id));
		refuses(save, raw => (raw.state.claimedRoutes[Object.keys(raw.state.claimedRoutes)[0]!] = 'stranger'));
		refuses(save, raw => (raw.state.trainDeck[0] = 'gold'));
		refuses(save, raw => (raw.state.players[1].color = raw.state.players[0].color));
		refuses(save, raw => (raw.state.events.at(-1).playerId = 'stranger'));
	});

	test('a save that breaks card, ticket or train piece conservation is refused', () => {
		const save = midGames.usa!;
		refuses(save, raw => (raw.state.players[0].hand.red += 1));
		refuses(save, raw => raw.state.trainDeck.pop());
		refuses(save, raw => raw.state.destinationDeck.push(raw.state.players[0].tickets[0]));
		refuses(save, raw => raw.state.destinationDeck.pop());
		refuses(save, raw => (raw.state.players[0].trains -= 1));
	});

	test('a save whose stack or mechanic state is corrupt is refused', () => {
		refuses(midGames.usa!, raw => (raw.state.stack = []));
		refuses(midGames.usa!, raw => raw.state.stack.push({ t: 'end-turn' }));
		refuses(midGames.usa!, raw => raw.state.stack.push({ t: 'wait-tunnel' }));
		refuses(midGames.usa!, raw => (raw.state.mechanics.stocks = { taken: {}, holdings: {} }));
		refuses(midGames.pennsylvania!, raw => (raw.state.mechanics.stocks.taken['pennsylvania-railroad'] = 99));
		refuses(midGames.pennsylvania!, raw => delete raw.state.mechanics.stocks.dummy);
		refuses(midGames['the-heart-of-africa']!, raw => raw.state.mechanics['terrain-cards'].deck.push('desert'));
		refuses(midGames.japan!, raw => (raw.state.mechanics['bullet-trains'].supply -= 1));
		refuses(midGames.europe!, raw => (raw.state.mechanics.stations.cities.atlantis = raw.state.players[0].id));
	});

	test('a history command carrying a field no command has is refused', () => {
		refuses(midGames.usa!, raw => (raw.state.history.at(-1).forged = true));
		refuses(midGames.usa!, raw => (raw.state.history.at(-1).playerId = 'stranger'));
	});
});
