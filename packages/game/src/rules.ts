import {
	TRAIN_CARDS,
	TRAIN_COLORS,
	type PlayerId,
	type RouteId,
	type TicketId,
	type TrainCard,
	type TrainColor,
} from './ids';
import { getGameMap } from './maps';
import type { DestinationTicket, GameMap, Route } from './maps/types';
import type { ClaimOptions, ClaimPayment, MechanicFrame } from './mechanics/types';
import { shuffle } from './rng';
import { findRoutePath } from './route-graph';
import { emitFrames, peekFrame, popFrame } from './stack';
import type { ClaimRouteCommand, EffectFrame, GameState, Phase, Player } from './state';

export function gameMap(state: Pick<GameState, 'mapId'>): GameMap {
	return getGameMap(state.mapId);
}

export function getRoute(state: Pick<GameState, 'mapId'>, routeId: RouteId): Route | undefined {
	return gameMap(state).route(routeId);
}

export function getTicket(state: Pick<GameState, 'mapId'>, ticketId: TicketId): DestinationTicket | undefined {
	return gameMap(state).ticket(ticketId);
}

export function currentPlayer(state: GameState): Player {
	return state.players[state.currentPlayerIndex]!;
}

export function playerById(state: GameState, playerId: unknown): Player | undefined {
	return state.players.find(player => player.id === playerId);
}

export function topFrame(state: Pick<GameState, 'stack'>): EffectFrame | undefined {
	return peekFrame(state.stack);
}

export function isMechanicFrame(state: Pick<GameState, 'mapId'>, frame: EffectFrame): frame is MechanicFrame {
	return gameMap(state).mechanics.some(mechanic => mechanic.waitFrames?.includes(frame.t as MechanicFrame['t']));
}

/** The coarse phase, read from the wait frame on top of the stack. */
export function phaseOf(state: GameState): Phase {
	const top = topFrame(state);
	if (!top) throw new Error('The game has no pending step.');
	switch (top.t) {
		case 'wait-opening-tickets':
			return { type: 'opening-tickets' };
		case 'wait-turn':
			return { type: 'turn', drawsTaken: 0 };
		case 'wait-second-draw':
			return { type: 'turn', drawsTaken: 1 };
		case 'wait-ticket-selection':
			return { type: 'ticket-selection', playerId: top.playerId, ticketIds: top.ticketIds, minimum: top.minimum };
		case 'game-over':
			return { type: 'game-over', winnerIds: top.winnerIds };
		case 'refill-market':
		case 'end-turn':
		case 'finalize-game':
			throw new Error(`The stack rests on the automatic frame '${top.t}'.`);
		default:
			return { type: 'mechanic', frame: top };
	}
}

export function isGameOver(state: GameState): boolean {
	return topFrame(state)?.t === 'game-over';
}

export function routeScore(state: GameState, route: Route): number {
	const map = gameMap(state);
	for (const mechanic of map.mechanics) {
		const points = mechanic.routePoints?.(state, route);
		if (points !== undefined) return points;
	}
	return map.rules.routeScores[route.length] ?? route.length;
}

// Points one claim scores, including what its options add.
export function claimScore(state: GameState, route: Route, options: ClaimOptions = {}): number {
	return gameMap(state).mechanics.reduce(
		(points, mechanic) => mechanic.claimPoints?.(state, route, options, points) ?? points,
		routeScore(state, route),
	);
}

export function claimTrains(state: GameState, route: Route): number {
	for (const mechanic of gameMap(state).mechanics) {
		const trains = mechanic.claimTrains?.(state, route);
		if (trains !== undefined) return trains;
	}
	return route.length;
}

export function openingTicketMinimum(state: Pick<GameState, 'mapId'>, offer: readonly TicketId[]): number {
	return Math.min(gameMap(state).rules.openingTickets.keep, offer.length);
}

export function canDrawTrainCards(state: GameState): boolean {
	return state.trainDeck.length > 0 || state.trainDiscard.length > 0;
}

// Train cards or any mechanic supply a draw may take from instead.
export function canDrawAnyCard(state: GameState): boolean {
	return canDrawTrainCards(state) || gameMap(state).mechanics.some(mechanic => mechanic.canDraw?.(state));
}

export function hasParallelConflict(state: GameState, routeToClaim: Route, playerId: PlayerId): boolean {
	if (!routeToClaim.parallelGroup) return false;
	const map = gameMap(state);
	const owners = map.routes
		.filter(route => route.parallelGroup === routeToClaim.parallelGroup && route.id !== routeToClaim.id)
		.flatMap(route => state.claimedRoutes[route.id] ?? []);
	return (
		owners.includes(playerId) || owners.length >= map.parallelLimit(routeToClaim.parallelGroup, state.players.length)
	);
}

/** The cards a claim pays: `locomotives` when given, otherwise as few as the hand allows. */
export function claimPayment(
	route: Route,
	player: Player,
	paymentColor: TrainColor,
	locomotives?: number,
): ClaimPayment {
	const wilds = locomotives ?? Math.max(route.locomotives, route.length - player.hand[paymentColor]);
	return { color: paymentColor, cars: route.length - wilds, locomotives: wilds };
}

/** Null when the player may claim the route with these cards and options, otherwise why not. */
export function canClaimRoute(
	state: GameState,
	playerId: PlayerId,
	routeId: RouteId,
	paymentColor: TrainColor,
	locomotives?: number,
	options?: ClaimOptions,
): string | null {
	const player = playerById(state, playerId);
	if (!player) return 'Unknown player.';
	const route = getRoute(state, routeId);
	if (!route) return 'Unknown route.';
	if (!(TRAIN_COLORS as readonly string[]).includes(paymentColor)) return 'Unknown card color.';
	if (state.claimedRoutes[routeId]) return 'That route is already claimed.';
	if (hasParallelConflict(state, route, player.id)) return 'The parallel route is not available in this game.';
	if (player.trains < claimTrains(state, route)) return 'Not enough train pieces.';
	if (route.color !== 'gray' && route.color !== paymentColor) return `This route requires ${route.color} cards.`;
	if (locomotives !== undefined && (!Number.isInteger(locomotives) || locomotives < 0 || locomotives > route.length)) {
		return 'Invalid locomotive count.';
	}
	const payment = claimPayment(route, player, paymentColor, locomotives);
	if (payment.locomotives < route.locomotives) return `This ferry needs ${route.locomotives} locomotives.`;
	if (payment.locomotives > route.length) return 'Invalid locomotive count.';
	if (player.hand[paymentColor] < payment.cars || player.hand.locomotive < payment.locomotives) {
		return 'Not enough matching cards.';
	}
	const claim: ClaimRouteCommand = {
		type: 'claim-route',
		playerId,
		routeId,
		paymentColor,
		...(locomotives === undefined ? {} : { locomotives }),
		...(options ? { options } : {}),
	};
	for (const mechanic of gameMap(state).mechanics) {
		const error = mechanic.validateClaim?.(state, player, route, claim);
		if (error) return error;
	}
	return null;
}

export function hasTurnAction(state: GameState): boolean {
	const player = currentPlayer(state);
	const map = gameMap(state);
	return (
		canDrawTrainCards(state) ||
		state.destinationDeck.length > 0 ||
		map.mechanics.some(mechanic => mechanic.hasTurnAction?.(state, player)) ||
		map.routes.some(
			route =>
				!state.claimedRoutes[route.id] &&
				TRAIN_COLORS.some(color => canClaimRoute(state, player.id, route.id, color) === null),
		)
	);
}

// Every route a player may travel on for tickets: their own claims plus whatever mechanics lend them.
export function ticketNetwork(state: GameState, playerId: PlayerId): Route[] {
	const map = gameMap(state);
	const own = map.routes.filter(route => state.claimedRoutes[route.id] === playerId);
	const extra = map.mechanics.flatMap(mechanic => mechanic.ticketRoutes?.(state, playerId) ?? []);
	return extra.length ? [...new Set([...own, ...extra])] : own;
}

export function shortestTicketConnection(
	state: GameState,
	playerId: PlayerId,
	ticket: Pick<DestinationTicket, 'cityA' | 'cityB'>,
	network: readonly Route[] = ticketNetwork(state, playerId),
): { routeId: RouteId; reverse: boolean }[] {
	const map = gameMap(state);
	const usable = new Set(network.map(route => route.id));
	const path = findRoutePath(map.graph, map.vertices(ticket.cityA), map.vertices(ticket.cityB), route =>
		usable.has(route.id) ? route.length : undefined,
	);
	return path?.steps.map(step => ({ routeId: step.route.id, reverse: step.reverse })) ?? [];
}

export function isTicketComplete(state: GameState, playerId: PlayerId, ticketId: TicketId): boolean {
	const ticket = getTicket(state, ticketId);
	return Boolean(ticket && shortestTicketConnection(state, playerId, ticket).length);
}

export function completedTicketIds(state: GameState, playerId: PlayerId): TicketId[] {
	const player = playerById(state, playerId);
	if (!player) return [];
	const network = ticketNetwork(state, playerId);
	const map = gameMap(state);
	return player.tickets.filter(ticketId => {
		const ticket = map.ticket(ticketId);
		return ticket !== undefined && shortestTicketConnection(state, playerId, ticket, network).length > 0;
	});
}

export function calculateLongestPath(state: GameState, playerId: PlayerId): number {
	const map = gameMap(state);
	const edges = map.routes.filter(route => state.claimedRoutes[route.id] === playerId);
	if (edges.length === 0) return 0;
	const edgeIndexById = new Map(edges.map((edge, index) => [edge.id, index]));
	const memo = new Map<string, number>();
	const visit = (vertex: string, used: bigint): number => {
		const key = `${vertex}:${used.toString(36)}`;
		const cached = memo.get(key);
		if (cached !== undefined) return cached;
		let longest = 0;
		for (const step of map.graph.get(vertex) ?? []) {
			const edgeIndex = edgeIndexById.get(step.route.id);
			if (edgeIndex === undefined) continue;
			const bit = 1n << BigInt(edgeIndex);
			if ((used & bit) !== 0n) continue;
			longest = Math.max(longest, step.route.length + visit(step.city, used | bit));
		}
		memo.set(key, longest);
		return longest;
	};
	const starts = [...map.graph].filter(([, steps]) => steps.some(step => edgeIndexById.has(step.route.id)));
	return Math.max(...starts.map(([vertex]) => visit(vertex, 0n)));
}

export function handCards(hand: Player['hand']): TrainCard[] {
	return TRAIN_CARDS.flatMap(card => Array<TrainCard>(hand[card]).fill(card));
}

export function handSize(hand: Player['hand']): number {
	return TRAIN_CARDS.reduce((sum, card) => sum + hand[card], 0);
}

// The helpers below mutate an immer draft inside a command or an automatic frame.

export function shuffleWithState<T>(draft: GameState, items: readonly T[]): T[] {
	return shuffle(draft.rng, items);
}

export function takeTrainDeckCard(draft: GameState): TrainCard | undefined {
	if (draft.trainDeck.length === 0 && draft.trainDiscard.length > 0) {
		draft.trainDeck = shuffleWithState(draft, draft.trainDiscard);
		draft.trainDiscard = [];
	}
	return draft.trainDeck.pop();
}

export function discardTrainCards(draft: GameState, color: TrainCard, count: number): void {
	for (let index = 0; index < count; index += 1) draft.trainDiscard.push(color);
}

/** Pays for, places and scores a validated claim. The caller ends the turn. */
export function completeClaim(draft: GameState, claim: ClaimRouteCommand, payment: ClaimPayment): void {
	const map = gameMap(draft);
	const player = currentPlayer(draft);
	const route = map.route(claim.routeId)!;
	discardTrainCards(draft, payment.color, payment.cars);
	discardTrainCards(draft, 'locomotive', payment.locomotives);
	player.hand[payment.color] -= payment.cars;
	player.hand.locomotive -= payment.locomotives;
	player.trains -= claimTrains(draft, route);
	const points = claimScore(draft, route, claim.options);
	player.score += points;
	draft.claimedRoutes[route.id] = player.id;
	draft.events.push({
		type: 'claim-route',
		playerId: player.id,
		turnNumber: draft.turnNumber,
		routeId: route.id,
		paymentColor: payment.color,
		cars: payment.cars,
		locomotives: payment.locomotives,
		points,
	});
	for (const mechanic of map.mechanics) mechanic.onClaim?.(draft, player, route, claim, payment);
}

/**
 * Takes one card draw out of the turn. Pops `wait-turn` or `wait-second-draw`, then emits what follows: a turn
 * that ends now goes to `end-turn`, a first draw opens `wait-second-draw`. `refill` restocks the market first.
 */
export function finishDraw(draft: GameState, options: { endsTurn?: boolean; refill?: boolean } = {}): void {
	const frame = popFrame(draft.stack);
	if (frame?.t !== 'wait-turn' && frame?.t !== 'wait-second-draw') {
		throw new Error(`A draw cannot finish on '${frame?.t}'.`);
	}
	const frames: EffectFrame[] = options.refill ? [{ t: 'refill-market' }] : [];
	if (frame.t === 'wait-turn') {
		if (!options.endsTurn) frames.push({ t: 'wait-second-draw' });
		frames.push({ t: 'end-turn' });
	}
	emitFrames(draft.stack, ...frames);
}
