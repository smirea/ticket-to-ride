import { validateCommand, type GameSession } from './engine';
import { TRAIN_CARDS, isPlayerColor, isTrainCard, isTrainColor } from './ids';
import { violations } from './invariants';
import { findGameMap } from './maps';
import type { GameMap } from './maps/types';
import { hasOnlyKeys, intIn, isCount, isRecord, stringOf } from './mechanics/parse';
import { jsonEqual } from './patch';
import { SAVE_VERSION, type GameState, type Save } from './state';

const STATE_KEYS = [
	'version',
	'mapId',
	'seed',
	'rng',
	'stack',
	'players',
	'currentPlayerIndex',
	'turnNumber',
	'trainDeck',
	'trainDiscard',
	'faceUpTrainCards',
	'destinationDeck',
	'openingTicketOffers',
	'claimedRoutes',
	'mechanics',
	'events',
	'finalRound',
	'finalResults',
	'history',
] as const;

class SaveError extends Error {
	constructor(path: string, message: string) {
		super(`Invalid save at ${path}: ${message}`);
	}
}

function fail(path: string, message: string): never {
	throw new SaveError(path, message);
}

function exactKeys(
	value: unknown,
	path: string,
	keys: readonly string[],
	optional: readonly string[] = [],
): Record<string, unknown> {
	if (!isRecord(value)) fail(path, 'expected an object');
	for (const key of keys) if (!(key in value)) fail(`${path}.${key}`, 'missing');
	if (!hasOnlyKeys(value, [...keys, ...optional])) {
		fail(path, `unexpected keys ${Object.keys(value).filter(key => !keys.includes(key) && !optional.includes(key))}`);
	}
	return value;
}

function int(value: unknown, path: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
	const parsed = intIn(value, min, max);
	if (parsed === undefined) fail(path, `expected an integer from ${min} to ${max}`);
	return parsed;
}

function list(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) fail(path, 'expected an array');
	return value;
}

function ticketIds(map: GameMap, value: unknown, path: string): void {
	list(value, path).forEach((id, index) => {
		if (typeof id !== 'string' || !map.ticket(id)) fail(`${path}[${index}]`, 'unknown ticket');
	});
}

function trainCards(value: unknown, path: string): void {
	list(value, path).forEach((card, index) => {
		if (!isTrainCard(card)) fail(`${path}[${index}]`, 'unknown train card');
	});
}

function playerList(map: GameMap, value: unknown): Set<string> {
	const players = list(value, 'state.players');
	if (!map.players.includes(players.length))
		fail('state.players', `${map.name} seats ${map.players.join(', ')} players`);
	const ids = new Set<string>();
	const colors = new Set<string>();
	players.forEach((raw, index) => {
		const path = `state.players[${index}]`;
		const player = exactKeys(raw, path, ['id', 'name', 'color', 'isBot', 'score', 'trains', 'hand', 'tickets']);
		const id = stringOf(player.id, 64) ?? fail(`${path}.id`, 'expected an id');
		if (ids.has(id)) fail(`${path}.id`, 'duplicate player');
		ids.add(id);
		if (typeof player.name !== 'string' || player.name.length > 64) fail(`${path}.name`, 'expected a name');
		if (!isPlayerColor(player.color) || colors.has(player.color))
			fail(`${path}.color`, 'expected a unique player color');
		colors.add(player.color);
		if (typeof player.isBot !== 'boolean') fail(`${path}.isBot`, 'expected a boolean');
		int(player.score, `${path}.score`);
		int(player.trains, `${path}.trains`, 0, map.rules.trainsPerPlayer);
		const hand = exactKeys(player.hand, `${path}.hand`, TRAIN_CARDS);
		for (const card of TRAIN_CARDS) int(hand[card], `${path}.hand.${card}`, 0);
		ticketIds(map, player.tickets, `${path}.tickets`);
	});
	return ids;
}

function checkFrames(state: GameState, map: GameMap, players: Set<string>): void {
	const stack = list(state.stack, 'state.stack');
	if (stack.length === 0) fail('state.stack', 'empty');
	const mechanicFrames = new Map(
		map.mechanics.flatMap(mechanic => (mechanic.waitFrames ?? []).map(t => [t as string, mechanic])),
	);
	stack.forEach((raw, index) => {
		const path = `state.stack[${index}]`;
		if (!isRecord(raw) || typeof raw.t !== 'string') fail(path, 'expected a frame');
		switch (raw.t) {
			case 'wait-opening-tickets':
			case 'wait-turn':
			case 'wait-second-draw':
			case 'refill-market':
			case 'end-turn':
			case 'finalize-game':
				exactKeys(raw, path, ['t']);
				return;
			case 'wait-ticket-selection': {
				const frame = exactKeys(raw, path, ['t', 'playerId', 'ticketIds', 'minimum']);
				if (typeof frame.playerId !== 'string' || !players.has(frame.playerId))
					fail(`${path}.playerId`, 'unknown player');
				ticketIds(map, frame.ticketIds, `${path}.ticketIds`);
				int(frame.minimum, `${path}.minimum`, 0, (frame.ticketIds as unknown[]).length);
				return;
			}
			case 'game-over': {
				const frame = exactKeys(raw, path, ['t', 'winnerIds']);
				list(frame.winnerIds, `${path}.winnerIds`).forEach(id => {
					if (typeof id !== 'string' || !players.has(id)) fail(`${path}.winnerIds`, 'unknown player');
				});
				return;
			}
			default: {
				const mechanic = mechanicFrames.get(raw.t) ?? fail(`${path}.t`, `unknown frame ${raw.t}`);
				const problem = mechanic.validateFrame?.(raw, state);
				if (problem) fail(path, problem);
			}
		}
	});
	const top = stack.at(-1) as { t: string };
	if (['refill-market', 'end-turn', 'finalize-game'].includes(top.t))
		fail('state.stack', 'rests on an automatic frame');
	if ((top.t === 'game-over') !== (state.finalResults !== null))
		fail('state.finalResults', 'must be set exactly once the game is over');
	if (top.t === 'wait-opening-tickets' && Object.keys(state.openingTicketOffers).length === 0) {
		fail('state.openingTicketOffers', 'nobody is left to choose opening tickets');
	}
	if (top.t !== 'wait-opening-tickets' && top.t !== 'game-over' && Object.keys(state.openingTicketOffers).length > 0) {
		fail('state.openingTicketOffers', 'opening offers remain after the opening');
	}
	if (
		top.t === 'wait-ticket-selection' &&
		(top as { playerId?: string }).playerId !== state.players[state.currentPlayerIndex]?.id
	) {
		fail('state.stack', 'tickets are offered to a player whose turn it is not');
	}
}

const PLAYER_EVENT = ['type', 'playerId', 'turnNumber'];

function checkEvents(state: GameState, map: GameMap, players: Set<string>): void {
	const mechanicEvents = new Set(map.mechanics.flatMap(mechanic => mechanic.eventTypes ?? []));
	list(state.events, 'state.events').forEach((raw, index) => {
		const path = `state.events[${index}]`;
		if (!isRecord(raw) || typeof raw.type !== 'string') fail(path, 'expected an event');
		const player = () => {
			if (typeof raw.playerId !== 'string' || !players.has(raw.playerId)) fail(`${path}.playerId`, 'unknown player');
			int(raw.turnNumber, `${path}.turnNumber`, 1);
		};
		switch (raw.type) {
			case 'game-started':
				exactKeys(raw, path, ['type', 'playerCount']);
				if (raw.playerCount !== state.players.length) fail(`${path}.playerCount`, 'does not match the players');
				return;
			case 'keep-tickets':
				exactKeys(raw, path, [...PLAYER_EVENT, 'count', 'ticketIds']);
				player();
				ticketIds(map, raw.ticketIds, `${path}.ticketIds`);
				if (raw.count !== (raw.ticketIds as unknown[]).length) fail(`${path}.count`, 'does not match the tickets');
				return;
			case 'draw-destination-tickets':
				exactKeys(raw, path, [...PLAYER_EVENT, 'count']);
				player();
				int(raw.count, `${path}.count`, 0);
				return;
			case 'draw-face-up':
				exactKeys(raw, path, [...PLAYER_EVENT, 'card']);
				player();
				if (!isTrainCard(raw.card)) fail(`${path}.card`, 'unknown train card');
				return;
			case 'draw-train-deck':
			case 'final-round':
			case 'pass':
				exactKeys(raw, path, PLAYER_EVENT);
				player();
				return;
			case 'claim-route':
				exactKeys(raw, path, [...PLAYER_EVENT, 'routeId', 'paymentColor', 'cars', 'locomotives', 'points']);
				player();
				if (typeof raw.routeId !== 'string' || !map.route(raw.routeId)) fail(`${path}.routeId`, 'unknown route');
				if (!isTrainColor(raw.paymentColor)) fail(`${path}.paymentColor`, 'unknown color');
				int(raw.cars, `${path}.cars`, 0);
				int(raw.locomotives, `${path}.locomotives`, 0);
				int(raw.points, `${path}.points`, 0);
				return;
			case 'market-reset':
				exactKeys(raw, path, ['type', 'turnNumber', 'discarded']);
				int(raw.turnNumber, `${path}.turnNumber`, 1);
				trainCards(raw.discarded, `${path}.discarded`);
				return;
			case 'game-over':
				exactKeys(raw, path, ['type', 'winnerIds']);
				list(raw.winnerIds, `${path}.winnerIds`).forEach(id => {
					if (typeof id !== 'string' || !players.has(id)) fail(`${path}.winnerIds`, 'unknown player');
				});
				return;
			case 'note':
				exactKeys(raw, path, ['type', 'text']);
				if (typeof raw.text !== 'string') fail(`${path}.text`, 'expected text');
				return;
			default:
				if (!mechanicEvents.has(raw.type)) fail(`${path}.type`, `unknown event ${raw.type}`);
				player();
		}
	});
}

function checkResults(state: GameState, players: Set<string>): void {
	if (state.finalRound !== null) {
		const round = exactKeys(state.finalRound, 'state.finalRound', ['triggeredBy', 'turnsRemaining']);
		if (typeof round.triggeredBy !== 'string' || !players.has(round.triggeredBy)) {
			fail('state.finalRound.triggeredBy', 'unknown player');
		}
		int(round.turnsRemaining, 'state.finalRound.turnsRemaining', 0, state.players.length);
	}
	if (state.finalResults === null) return;
	const results = list(state.finalResults, 'state.finalResults');
	const seen = new Set<string>();
	results.forEach((raw, index) => {
		const path = `state.finalResults[${index}]`;
		const result = exactKeys(raw, path, [
			'playerId',
			'routePoints',
			'ticketPoints',
			'completedTickets',
			'longestPath',
			'longestRouteBonus',
			'bonuses',
			'finalScore',
			'rank',
		]);
		if (typeof result.playerId !== 'string' || !players.has(result.playerId) || seen.has(result.playerId)) {
			fail(`${path}.playerId`, 'unknown or repeated player');
		}
		seen.add(result.playerId);
		for (const key of ['routePoints', 'ticketPoints', 'finalScore']) int(result[key], `${path}.${key}`);
		for (const key of ['completedTickets', 'longestPath', 'longestRouteBonus']) int(result[key], `${path}.${key}`, 0);
		int(result.rank, `${path}.rank`, 1, state.players.length);
		list(result.bonuses, `${path}.bonuses`).forEach((line, lineIndex) => {
			const bonus = exactKeys(line, `${path}.bonuses[${lineIndex}]`, ['id', 'label', 'points'], ['group']);
			if (typeof bonus.id !== 'string' || typeof bonus.label !== 'string') fail(`${path}.bonuses`, 'bad line');
			int(bonus.points, `${path}.bonuses[${lineIndex}].points`);
			if (bonus.group !== undefined && typeof bonus.group !== 'string') fail(`${path}.bonuses`, 'bad group');
		});
	});
	if (seen.size !== state.players.length) fail('state.finalResults', 'must list every player');
}

/** Parses a stored save, rejecting anything that is not a complete, consistent game. */
export function parseSave(raw: unknown): Save {
	const save = exactKeys(raw, 'save', ['version', 'state']);
	if (save.version !== SAVE_VERSION) fail('save.version', `expected ${SAVE_VERSION}`);
	const state = exactKeys(save.state, 'state', STATE_KEYS) as unknown as GameState;
	if (state.version !== SAVE_VERSION) fail('state.version', `expected ${SAVE_VERSION}`);
	const map =
		(typeof state.mapId === 'string' ? findGameMap(state.mapId) : undefined) ?? fail('state.mapId', 'unknown map');
	if (!stringOf(state.seed, 256)) fail('state.seed', 'expected a seed');
	const rng = exactKeys(state.rng, 'state.rng', ['state']);
	int(rng.state, 'state.rng.state', 0, 0xffffffff);
	const players = playerList(map, state.players);
	int(state.currentPlayerIndex, 'state.currentPlayerIndex', 0, state.players.length - 1);
	int(state.turnNumber, 'state.turnNumber', 1);
	trainCards(state.trainDeck, 'state.trainDeck');
	trainCards(state.trainDiscard, 'state.trainDiscard');
	trainCards(state.faceUpTrainCards, 'state.faceUpTrainCards');
	ticketIds(map, state.destinationDeck, 'state.destinationDeck');
	if (!isRecord(state.openingTicketOffers)) fail('state.openingTicketOffers', 'expected an object');
	for (const [playerId, offer] of Object.entries(state.openingTicketOffers)) {
		if (!players.has(playerId)) fail('state.openingTicketOffers', `unknown player ${playerId}`);
		ticketIds(map, offer, `state.openingTicketOffers.${playerId}`);
	}
	if (!isRecord(state.claimedRoutes)) fail('state.claimedRoutes', 'expected an object');
	for (const [routeId, owner] of Object.entries(state.claimedRoutes)) {
		if (!map.route(routeId)) fail('state.claimedRoutes', `unknown route ${routeId}`);
		if (typeof owner !== 'string' || !players.has(owner)) fail(`state.claimedRoutes.${routeId}`, 'unknown player');
	}
	if (!isRecord(state.mechanics)) fail('state.mechanics', 'expected an object');
	const stateful = map.mechanics.filter(mechanic => mechanic.validateState);
	if (
		!hasOnlyKeys(
			state.mechanics,
			stateful.map(mechanic => mechanic.id),
		)
	)
		fail('state.mechanics', 'unknown mechanic');
	for (const mechanic of stateful) {
		if (!(mechanic.id in state.mechanics)) fail(`state.mechanics.${mechanic.id}`, 'missing');
		const problem = mechanic.validateState!(state, map);
		if (problem) fail(`state.mechanics.${mechanic.id}`, problem);
	}
	if (state.finalRound !== null && !isRecord(state.finalRound)) fail('state.finalRound', 'expected an object or null');
	if (state.finalResults !== null && !Array.isArray(state.finalResults))
		fail('state.finalResults', 'expected a list or null');
	checkResults(state, players);
	checkFrames(state, map, players);
	checkEvents(state, map, players);
	list(state.history, 'state.history').forEach((cmd, index) => {
		const path = `state.history[${index}]`;
		if (!isRecord(cmd) || typeof cmd.playerId !== 'string' || !players.has(cmd.playerId)) fail(path, 'unknown player');
		let parsed: unknown;
		try {
			parsed = validateCommand(map.id, cmd.playerId, cmd);
		} catch (error) {
			fail(path, (error as Error).message);
		}
		if (!jsonEqual(parsed, cmd)) fail(path, 'carries fields a command does not have');
	});
	if (!isCount(state.turnNumber)) fail('state.turnNumber', 'expected a count');
	const problems = violations(state);
	if (problems.length) fail('state', problems.join('; '));
	return { version: SAVE_VERSION, state: JSON.parse(JSON.stringify(state)) as GameState };
}

export function toSave(source: GameSession | GameState): Save {
	const state = 'dispatch' in source ? source.state : source;
	return { version: SAVE_VERSION, state: JSON.parse(JSON.stringify(state)) as GameState };
}
