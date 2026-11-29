import { produce } from 'immer';
import {
	PLAYER_COLORS,
	TRAIN_COLORS,
	emptyHand,
	isTrainColor,
	type MapId,
	type PlayerId,
	type TicketId,
	type TrainCard,
} from './ids';
import { DEFAULT_MAP_ID, getGameMap } from './maps';
import type { GameMap } from './maps/types';
import { intIn, isRecord, stringOf } from './mechanics/parse';
import type { ClaimOptions, MechanicCommand, MechanicCommandDef, ScoreLine } from './mechanics/types';
import { createRng, shuffle } from './rng';
import {
	calculateLongestPath,
	canClaimRoute,
	canDrawAnyCard,
	canDrawTrainCards,
	claimPayment,
	completeClaim,
	currentPlayer,
	finishDraw,
	gameMap,
	hasTurnAction,
	isMechanicFrame,
	isTicketComplete,
	openingTicketMinimum,
	playerById,
	takeTrainDeckCard,
	topFrame,
} from './rules';
import {
	createStackEngine,
	emitFrames,
	popFrame,
	resolveStack,
	stackFromSequence,
	type StackSession,
	type StackStepResult,
	type StackTransition,
} from './stack';
import {
	SAVE_VERSION,
	type ClaimRouteCommand,
	type Command,
	type CoreAutoFrame,
	type CoreCommand,
	type EffectFrame,
	type FinalPlayerResult,
	type GameEvent,
	type GameState,
	type Player,
	type Save,
} from './state';
import { buildAnimationCues, type AnimationCue } from './timeline';

export * from './rules';

export type GameStepResult = StackStepResult<GameState, EffectFrame, GameEvent, AnimationCue>;
export type GameTransition = StackTransition<GameState, EffectFrame, Command, GameEvent, AnimationCue>;
export type GameSession = StackSession<GameState, EffectFrame, Command, GameEvent, AnimationCue>;

export interface CreateGameOptions {
	mapId?: MapId;
	seed: string;
	humanName?: string;
	botCount?: number;
	players?: Array<Pick<Player, 'id' | 'name' | 'color' | 'isBot'>>;
	startingPlayerId?: PlayerId;
}

const AUTO_FRAMES: ReadonlySet<string> = new Set<CoreAutoFrame['t']>(['refill-market', 'end-turn', 'finalize-game']);

// Mechanics only push wait frames, so every frame that is not a core automatic step waits for a command.
export function isWaitFrame(frame: EffectFrame): boolean {
	return !AUTO_FRAMES.has(frame.t);
}

type CoreDef<T extends CoreCommand['type']> = {
	frames: readonly EffectFrame['t'][];
	check(state: GameState, cmd: Extract<CoreCommand, { type: T }>): string | null;
	apply(draft: GameState, cmd: Extract<CoreCommand, { type: T }>): void;
};

function checkKeep(offer: readonly TicketId[], minimum: number, kept: readonly TicketId[]): string | null {
	if (new Set(kept).size !== kept.length) return 'Choose each ticket once.';
	if (kept.length < minimum) return `Keep at least ${minimum} tickets.`;
	if (kept.some(ticketId => !offer.includes(ticketId))) return 'A selected ticket was not offered.';
	return null;
}

function keepOffer(draft: GameState, playerId: PlayerId, offer: readonly TicketId[], kept: readonly TicketId[]): void {
	const map = gameMap(draft);
	playerById(draft, playerId)!.tickets.push(...kept);
	// Returned tickets go to the bottom of the deck; long tickets that are not kept leave the game.
	draft.destinationDeck.unshift(...offer.filter(ticketId => !kept.includes(ticketId) && !map.ticket(ticketId)?.long));
	draft.events.push({
		type: 'keep-tickets',
		playerId,
		turnNumber: draft.turnNumber,
		count: kept.length,
		ticketIds: [...kept],
	});
}

function drawDestinationIds(deck: TicketId[], count: number): TicketId[] {
	const drawn: TicketId[] = [];
	while (drawn.length < count) {
		const ticketId = deck.pop();
		if (!ticketId) break;
		drawn.push(ticketId);
	}
	return drawn;
}

const CORE_COMMANDS: { [T in CoreCommand['type']]: CoreDef<T> } = {
	'keep-opening-tickets': {
		frames: ['wait-opening-tickets'],
		check(state, cmd) {
			const offer = state.openingTicketOffers[cmd.playerId];
			if (!offer) return 'That player has no opening tickets to choose.';
			return checkKeep(offer, openingTicketMinimum(state, offer), cmd.ticketIds);
		},
		apply(draft, cmd) {
			const offer = [...draft.openingTicketOffers[cmd.playerId]!];
			delete draft.openingTicketOffers[cmd.playerId];
			keepOffer(draft, cmd.playerId, offer, cmd.ticketIds);
		},
	},
	'keep-tickets': {
		frames: ['wait-ticket-selection'],
		check(state, cmd) {
			const frame = topFrame(state) as Extract<EffectFrame, { t: 'wait-ticket-selection' }>;
			if (frame.playerId !== cmd.playerId) return 'These tickets were not offered to you.';
			return checkKeep(frame.ticketIds, frame.minimum, cmd.ticketIds);
		},
		apply(draft, cmd) {
			const frame = popFrame(draft.stack) as Extract<EffectFrame, { t: 'wait-ticket-selection' }>;
			keepOffer(draft, cmd.playerId, [...frame.ticketIds], cmd.ticketIds);
		},
	},
	'draw-destination-tickets': {
		frames: ['wait-turn'],
		check: state => (state.destinationDeck.length === 0 ? 'There are no destination tickets left.' : null),
		apply(draft, cmd) {
			popFrame(draft.stack);
			const { deal, keep } = gameMap(draft).rules.ticketDraw;
			const offered = drawDestinationIds(draft.destinationDeck, deal);
			draft.events.push({
				type: 'draw-destination-tickets',
				playerId: cmd.playerId,
				turnNumber: draft.turnNumber,
				count: offered.length,
			});
			emitFrames(
				draft.stack,
				{
					t: 'wait-ticket-selection',
					playerId: cmd.playerId,
					ticketIds: offered,
					minimum: Math.min(keep, offered.length),
				},
				{ t: 'end-turn' },
			);
		},
	},
	'draw-face-up': {
		frames: ['wait-turn', 'wait-second-draw'],
		check(state, cmd) {
			if (!canDrawTrainCards(state)) return 'There are no train cards left to draw.';
			const card = Number.isInteger(cmd.index) ? state.faceUpTrainCards[cmd.index] : undefined;
			if (!card) return 'Choose an available face-up card.';
			if (card === 'locomotive' && topFrame(state)?.t === 'wait-second-draw') {
				return 'A face-up locomotive can only be the first and only draw.';
			}
			return null;
		},
		apply(draft, cmd) {
			const card = draft.faceUpTrainCards.splice(cmd.index, 1)[0]!;
			currentPlayer(draft).hand[card] += 1;
			draft.events.push({ type: 'draw-face-up', playerId: cmd.playerId, turnNumber: draft.turnNumber, card });
			finishDraw(draft, { endsTurn: card === 'locomotive', refill: true });
		},
	},
	'draw-train-deck': {
		frames: ['wait-turn', 'wait-second-draw'],
		check: state => (canDrawTrainCards(state) ? null : 'There are no train cards left to draw.'),
		apply(draft, cmd) {
			const card = takeTrainDeckCard(draft)!;
			currentPlayer(draft).hand[card] += 1;
			draft.events.push({ type: 'draw-train-deck', playerId: cmd.playerId, turnNumber: draft.turnNumber });
			finishDraw(draft);
		},
	},
	'claim-route': {
		frames: ['wait-turn'],
		check: (state, cmd) =>
			canClaimRoute(state, cmd.playerId, cmd.routeId, cmd.paymentColor, cmd.locomotives, cmd.options),
		apply(draft, cmd) {
			popFrame(draft.stack);
			const map = gameMap(draft);
			const claim = copyJson(cmd);
			const payment = claimPayment(
				map.route(claim.routeId)!,
				currentPlayer(draft),
				claim.paymentColor,
				claim.locomotives,
			);
			for (const mechanic of map.mechanics) {
				if (mechanic.interceptClaim?.(draft, claim, payment)) return;
			}
			completeClaim(draft, claim, payment);
			emitFrames(draft.stack, { t: 'end-turn' });
		},
	},
	pass: {
		frames: ['wait-turn'],
		check: state => (hasTurnAction(state) ? 'You still have a move available.' : null),
		apply(draft, cmd) {
			popFrame(draft.stack);
			draft.events.push({ type: 'pass', playerId: cmd.playerId, turnNumber: draft.turnNumber });
			// `history` already ends with this pass.
			const recent = draft.history.slice(-draft.players.length);
			const everyonePassed = recent.length === draft.players.length && recent.every(item => item.type === 'pass');
			emitFrames(draft.stack, everyonePassed ? { t: 'finalize-game' } : { t: 'end-turn' });
		},
	},
};

function isCoreCommand(type: string): type is CoreCommand['type'] {
	return Object.hasOwn(CORE_COMMANDS, type);
}

function mechanicCommand(map: GameMap, type: string): MechanicCommandDef | undefined {
	for (const mechanic of map.mechanics) {
		const def = mechanic.commands?.[type];
		if (def) return def;
	}
	return undefined;
}

const DRAW_FRAMES: readonly string[] = ['wait-turn', 'wait-second-draw'];

function framesFor(def: MechanicCommandDef): readonly string[] {
	if (def.timing === 'turn') return ['wait-turn'];
	if (def.timing === 'draw') return DRAW_FRAMES;
	return def.frames ?? [];
}

function disallowed(state: GameState, top: EffectFrame, type: string): string {
	const keepsTickets = type === 'keep-tickets' || type === 'keep-opening-tickets';
	if (top.t === 'wait-opening-tickets' || top.t === 'wait-ticket-selection') {
		return keepsTickets ? 'That ticket selection is not available.' : 'Finish selecting tickets first.';
	}
	if (keepsTickets) return 'No tickets are being selected.';
	if (isMechanicFrame(state, top)) return 'Finish the current move first.';
	if (top.t === 'wait-second-draw') {
		return type === 'claim-route'
			? 'A route cannot be claimed after drawing.'
			: 'Only a second train card can be drawn now.';
	}
	return 'That action is not available now.';
}

/** The single legality oracle: null when `cmd` is legal in `state`, otherwise why it is not. */
export function reject(state: GameState, cmd: Command): string | null {
	if (!isRecord(cmd) || typeof cmd.type !== 'string') return 'Unknown command.';
	const top = topFrame(state);
	if (!top) return 'The game has no pending step.';
	if (top.t === 'game-over') return 'The game is over.';
	if (!playerById(state, cmd.playerId)) return 'Unknown player.';
	const map = gameMap(state);
	const core = isCoreCommand(cmd.type) ? (CORE_COMMANDS[cmd.type] as CoreDef<CoreCommand['type']>) : undefined;
	const def = core ? undefined : mechanicCommand(map, cmd.type);
	if (!core && !def) return 'That action is not available on this map.';
	const frames = core ? core.frames : framesFor(def!);
	if (!frames.includes(top.t)) return disallowed(state, top, cmd.type);
	if (top.t !== 'wait-opening-tickets' && cmd.playerId !== currentPlayer(state).id) return 'It is not your turn.';
	if ('playerId' in top && top.playerId !== cmd.playerId) return 'It is not your move.';
	return core ? core.check(state, cmd as CoreCommand) : def!.check(state, cmd as MechanicCommand);
}

function copyJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** Applies a command `reject` accepted to a draft. */
export function applyCommand(draft: GameState, cmd: Command): void {
	draft.history.push(copyJson(cmd));
	if (isCoreCommand(cmd.type)) {
		(CORE_COMMANDS[cmd.type] as CoreDef<CoreCommand['type']>).apply(draft, cmd as CoreCommand);
		return;
	}
	mechanicCommand(gameMap(draft), cmd.type)!.apply(draft, cmd as MechanicCommand);
}

const MARKET_SIZE = 5;
// A market that keeps dealing three locomotives would loop forever on a deck made mostly of them.
const MAX_MARKET_RESETS = 1000;

function refillMarket(draft: GameState): void {
	const deal = () => {
		while (draft.faceUpTrainCards.length < MARKET_SIZE) {
			const card = takeTrainDeckCard(draft);
			if (!card) break;
			draft.faceUpTrainCards.push(card);
		}
	};
	deal();
	const nonLocomotives = () =>
		[...draft.faceUpTrainCards, ...draft.trainDeck, ...draft.trainDiscard].filter(card => card !== 'locomotive').length;
	let resets = 0;
	while (
		draft.faceUpTrainCards.filter(card => card === 'locomotive').length >= 3 &&
		draft.faceUpTrainCards.length === MARKET_SIZE &&
		nonLocomotives() >= 3 &&
		resets < MAX_MARKET_RESETS
	) {
		const discarded = [...draft.faceUpTrainCards];
		draft.trainDiscard.push(...discarded);
		draft.faceUpTrainCards = [];
		draft.events.push({ type: 'market-reset', turnNumber: draft.turnNumber, discarded });
		deal();
		resets += 1;
	}
}

function endTurn(draft: GameState): void {
	// Discards reshuffled by later draws must also restock a market that ran short.
	refillMarket(draft);
	const player = currentPlayer(draft);
	const map = gameMap(draft);
	if (draft.finalRound) {
		draft.finalRound.turnsRemaining -= 1;
		if (draft.finalRound.turnsRemaining === 0) {
			draft.turnNumber += 1;
			emitFrames(draft.stack, { t: 'finalize-game' });
			return;
		}
	} else if (
		(player.trains <= map.rules.finalRoundTrains &&
			!map.mechanics.some(mechanic => mechanic.holdsFinalRound?.(draft))) ||
		map.mechanics.some(mechanic => mechanic.triggersFinalRound?.(draft, player))
	) {
		draft.finalRound = { triggeredBy: player.id, turnsRemaining: draft.players.length };
		draft.events.push({ type: 'final-round', playerId: player.id, turnNumber: draft.turnNumber });
	}
	draft.currentPlayerIndex = (draft.currentPlayerIndex + 1) % draft.players.length;
	draft.turnNumber += 1;
	emitFrames(draft.stack, { t: 'wait-turn' });
}

function finalizeGame(draft: GameState): void {
	const map = gameMap(draft);
	const longestPaths = new Map(draft.players.map(player => [player.id, calculateLongestPath(draft, player.id)]));
	const longestPath = Math.max(...longestPaths.values());
	const mechanicLines: Record<PlayerId, ScoreLine[]>[] = map.mechanics.map(mechanic => mechanic.scoring?.(draft) ?? {});
	const results: FinalPlayerResult[] = draft.players.map(player => {
		let ticketPoints = 0;
		let completedTickets = 0;
		for (const ticketId of player.tickets) {
			const destination = map.ticket(ticketId);
			if (!destination) continue;
			if (isTicketComplete(draft, player.id, ticketId)) {
				ticketPoints += destination.points;
				completedTickets += 1;
			} else {
				ticketPoints -= destination.points;
			}
		}
		const playerLongestPath = longestPaths.get(player.id) ?? 0;
		const longestRouteBonus =
			map.rules.longestPathBonus > 0 && longestPath > 0 && playerLongestPath === longestPath
				? map.rules.longestPathBonus
				: 0;
		return {
			playerId: player.id,
			routePoints: player.score,
			ticketPoints,
			completedTickets,
			longestPath: playerLongestPath,
			longestRouteBonus,
			bonuses: mechanicLines.flatMap(lines => lines[player.id] ?? []),
			finalScore: 0,
			rank: 0,
		};
	});
	if (map.rules.globetrotterBonus > 0) {
		const most = Math.max(...results.map(result => result.completedTickets));
		for (const result of results) {
			if (most > 0 && result.completedTickets === most) {
				result.bonuses.push({ id: 'globetrotter', label: 'Globetrotter', points: map.rules.globetrotterBonus });
			}
		}
	}
	for (const result of results) {
		result.finalScore =
			result.routePoints +
			result.ticketPoints +
			result.longestRouteBonus +
			result.bonuses.reduce((sum, line) => sum + line.points, 0);
		playerById(draft, result.playerId)!.score = result.finalScore;
	}
	const tiebreaks = new Map(
		results.map(result => [
			result.playerId,
			map.mechanics.map(mechanic => mechanic.tiebreak?.(draft, result.playerId) ?? 0),
		]),
	);
	const compare = (left: FinalPlayerResult, right: FinalPlayerResult) =>
		right.finalScore - left.finalScore ||
		right.completedTickets - left.completedTickets ||
		tiebreaks
			.get(right.playerId)!
			.reduce((order, value, index) => order || value - tiebreaks.get(left.playerId)![index]!, 0) ||
		right.longestRouteBonus - left.longestRouteBonus;
	results.sort(compare);
	for (const [index, result] of results.entries()) {
		const previous = results[index - 1];
		result.rank = previous && compare(previous, result) === 0 ? previous.rank : index + 1;
	}
	draft.finalResults = results;
	const winnerIds = results.filter(result => result.rank === 1).map(result => result.playerId);
	draft.events.push({ type: 'game-over', winnerIds });
	draft.stack.splice(0, draft.stack.length);
	emitFrames(draft.stack, { t: 'game-over', winnerIds });
}

export function runAutoFrame(draft: GameState, frame: EffectFrame): void {
	switch (frame.t) {
		case 'refill-market':
			refillMarket(draft);
			return;
		case 'end-turn':
			endTurn(draft);
			return;
		case 'finalize-game':
			finalizeGame(draft);
			return;
		default:
			throw new Error(`No automatic step for frame '${frame.t}'.`);
	}
}

/** Pops wait frames whose condition already holds. */
export function pruneWait(draft: GameState, frame: EffectFrame): boolean {
	if (frame.t === 'wait-opening-tickets') return Object.keys(draft.openingTicketOffers).length === 0;
	if (frame.t === 'wait-second-draw') return !canDrawAnyCard(draft);
	return false;
}

export const gameEngine = createStackEngine<GameState, EffectFrame, Command, GameEvent, AnimationCue>({
	getStack: state => state.stack,
	isWait: isWaitFrame,
	runAuto: runAutoFrame,
	pruneWait,
	check: reject,
	apply: applyCommand,
	deriveEvents: (before, after) => after.events.slice(before.events.length),
	deriveCues: buildAnimationCues,
});

export function step(state: GameState, cmd: Command): GameStepResult {
	return gameEngine.step(state, cmd);
}

export function createGameSession(source: { save: Save } | { state: GameState } | CreateGameOptions): GameSession {
	const state = 'save' in source ? source.save.state : 'state' in source ? source.state : createGame(source);
	return gameEngine.createSession(state);
}

const BOT_NAMES = ['You', 'Maya', 'Jasper', 'Nora', 'Theo'];

export function createGame(options: CreateGameOptions): GameState {
	const map = getGameMap(options.mapId ?? DEFAULT_MAP_ID);
	if (typeof options.seed !== 'string' || options.seed.length === 0) throw new Error('A game needs a seed.');
	const maxPlayers = Math.max(...map.players);
	const botCount = options.botCount ?? Math.min(3, maxPlayers - 1);
	if (!options.players && (!Number.isInteger(botCount) || botCount < 1)) {
		throw new Error('botCount must be a positive integer');
	}
	const configured =
		options.players ??
		Array.from({ length: botCount + 1 }, (_, index) => ({
			id: index === 0 ? 'player' : `bot-${index}`,
			name: index === 0 ? (options.humanName ?? BOT_NAMES[0]!) : BOT_NAMES[index]!,
			color: PLAYER_COLORS[index]!,
			isBot: index !== 0,
		}));
	if (!map.players.includes(configured.length)) {
		throw new Error(`${map.name} supports ${map.players.join(', ')} players, not ${configured.length}.`);
	}
	if (
		new Set(configured.map(player => player.id)).size !== configured.length ||
		new Set(configured.map(player => player.color)).size !== configured.length
	) {
		throw new Error('Player IDs and colors must be unique.');
	}
	if (
		configured.some(player => !stringOf(player.id, 64) || !(PLAYER_COLORS as readonly string[]).includes(player.color))
	) {
		throw new Error('Player IDs must be 1 to 64 characters and colors must be player colors.');
	}
	const start = options.startingPlayerId ? configured.findIndex(player => player.id === options.startingPlayerId) : 0;
	if (start < 0) throw new Error('startingPlayerId must identify a configured player.');

	const rng = createRng(options.seed);
	const { perColor, locomotives } = map.rules.trainDeck;
	const trainDeck = shuffle(rng, [
		...TRAIN_COLORS.flatMap(color => Array<TrainCard>(perColor).fill(color)),
		...Array<TrainCard>(locomotives).fill('locomotive'),
	]);
	const destinationDeck = shuffle(
		rng,
		map.tickets.filter(ticket => !ticket.long).map(ticket => ticket.id),
	);
	const longDeck =
		map.rules.openingTickets.longDeal > 0
			? shuffle(
					rng,
					map.tickets.filter(ticket => ticket.long).map(ticket => ticket.id),
				)
			: [];
	const players: Player[] = [...configured.slice(start), ...configured.slice(0, start)].map(player => ({
		id: player.id,
		name: player.name,
		color: player.color,
		isBot: player.isBot,
		score: 0,
		trains: map.rules.trainsPerPlayer,
		hand: emptyHand(),
		tickets: [],
	}));
	for (let round = 0; round < map.rules.startingHand; round += 1) {
		for (const player of players) {
			const card = trainDeck.pop();
			if (card) player.hand[card] += 1;
		}
	}
	// Long tickets that are not dealt stay in the box.
	const openingTicketOffers = Object.fromEntries(
		players.map(player => [
			player.id,
			[
				...drawDestinationIds(longDeck, map.rules.openingTickets.longDeal),
				...drawDestinationIds(destinationDeck, map.rules.openingTickets.deal),
			],
		]),
	);
	const base: GameState = {
		version: SAVE_VERSION,
		mapId: map.id,
		seed: options.seed,
		rng,
		stack: stackFromSequence<EffectFrame>({ t: 'refill-market' }, { t: 'wait-opening-tickets' }, { t: 'wait-turn' }),
		players,
		currentPlayerIndex: 0,
		turnNumber: 1,
		trainDeck,
		trainDiscard: [],
		faceUpTrainCards: [],
		destinationDeck,
		openingTicketOffers,
		claimedRoutes: {},
		mechanics: {},
		events: [{ type: 'game-started', playerCount: players.length }],
		finalRound: null,
		finalResults: null,
		history: [],
	};
	return produce(base, draft => {
		for (const mechanic of map.mechanics) mechanic.setup?.(draft);
		resolveStack(draft, { getStack: state => state.stack, isWait: isWaitFrame, runAuto: runAutoFrame, pruneWait });
	});
}

const MAX_TICKET_IDS = 16;

function ticketIdsOf(value: unknown): TicketId[] | string {
	if (!Array.isArray(value) || value.length > MAX_TICKET_IDS) return `ticketIds must be at most ${MAX_TICKET_IDS} ids.`;
	const ids = value.map(id => stringOf(id, 64));
	return ids.every(id => id !== undefined) ? (ids as TicketId[]) : 'ticketIds must be ticket ids.';
}

function claimOptionsOf(map: GameMap, raw: unknown): ClaimOptions | string | undefined {
	if (raw === undefined) return undefined;
	if (!isRecord(raw)) return 'options must be an object.';
	const options: ClaimOptions = {};
	for (const mechanic of map.mechanics) {
		const picked = mechanic.parseClaimOptions?.(raw);
		if (typeof picked === 'string') return picked;
		Object.assign(options, picked);
	}
	return options;
}

function parseCommand(map: GameMap, playerId: PlayerId, raw: Record<string, unknown>): Command | string {
	const type = raw.type;
	switch (type) {
		case 'keep-opening-tickets':
		case 'keep-tickets': {
			const ticketIds = ticketIdsOf(raw.ticketIds);
			return typeof ticketIds === 'string' ? ticketIds : { type, playerId, ticketIds };
		}
		case 'draw-destination-tickets':
		case 'draw-train-deck':
		case 'pass':
			return { type, playerId };
		case 'draw-face-up': {
			const index = intIn(raw.index, 0, 15);
			return index === undefined ? 'index must be an integer from 0 to 15.' : { type, playerId, index };
		}
		case 'claim-route': {
			const routeId = stringOf(raw.routeId, 128);
			if (routeId === undefined) return 'routeId must be a route id.';
			if (!isTrainColor(raw.paymentColor)) return 'paymentColor must be a train color.';
			const claim: ClaimRouteCommand = { type, playerId, routeId, paymentColor: raw.paymentColor };
			if (raw.locomotives !== undefined) {
				const locomotives = intIn(raw.locomotives, 0, 32);
				if (locomotives === undefined) return 'locomotives must be an integer from 0 to 32.';
				claim.locomotives = locomotives;
			}
			const options = claimOptionsOf(map, raw.options);
			if (typeof options === 'string') return options;
			if (options) claim.options = options;
			return claim;
		}
		default: {
			const def = typeof type === 'string' ? mechanicCommand(map, type) : undefined;
			if (!def) return 'That action is not available on this map.';
			const payload = def.parse(raw);
			return typeof payload === 'string' ? payload : ({ ...payload, type, playerId } as Command);
		}
	}
}

/**
 * Parses an untrusted command for a map. Unknown fields are stripped so they never reach the stored history, and
 * the trusted `playerId` replaces whatever the payload claims.
 */
export function validateCommand(mapId: MapId, playerId: PlayerId, raw: unknown): Command {
	const map = getGameMap(mapId);
	if (!stringOf(playerId, 64)) throw new Error('Invalid player id.');
	if (!isRecord(raw) || typeof raw.type !== 'string') throw new Error('A command needs a type.');
	const parsed = parseCommand(map, playerId, raw);
	if (typeof parsed === 'string') throw new Error(parsed);
	return parsed;
}
