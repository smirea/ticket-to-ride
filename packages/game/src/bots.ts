import { reject, step } from './engine';
import { TRAIN_COLORS, type TicketId, type TrainColor } from './ids';
import type { Route } from './maps/types';
import type { ClaimOptions } from './mechanics/types';
import {
	canClaimRoute,
	canDrawTrainCards,
	claimPayment,
	claimTrains,
	currentPlayer,
	gameMap,
	getTicket,
	hasParallelConflict,
	isTicketComplete,
	openingTicketMinimum,
	ticketNetwork,
	topFrame,
} from './rules';
import { findRoutePath } from './route-graph';
import type { ClaimRouteCommand, Command, GameState, Player } from './state';

const BOT_NEW_TICKET_MIN_TRAINS = 15;

function paymentColorForRoute(player: Player, route: Route): TrainColor | undefined {
	if (player.hand.locomotive < route.locomotives) return undefined;
	const colors = route.color === 'gray' ? TRAIN_COLORS : [route.color];
	return colors
		.filter(color => player.hand[color] + player.hand.locomotive >= route.length)
		.sort((left, right) => player.hand[right] - player.hand[left] || left.localeCompare(right))[0];
}

interface BotTicketPlan {
	ticketId: TicketId;
	routes: Route[];
	remainingCost: number;
}

function shortestTicketPath(state: GameState, player: Player, ticketId: TicketId): BotTicketPlan | undefined {
	const map = gameMap(state);
	const ticket = map.ticket(ticketId);
	if (!ticket) return undefined;
	const usable = new Set(ticketNetwork(state, player.id).map(route => route.id));
	const path = findRoutePath(map.graph, map.vertices(ticket.cityA), map.vertices(ticket.cityB), route => {
		if (usable.has(route.id)) return 0;
		if (
			state.claimedRoutes[route.id] ||
			claimTrains(state, route) > player.trains ||
			hasParallelConflict(state, route, player.id)
		) {
			return undefined;
		}
		return route.length;
	});
	if (!path || path.cost > player.trains) return undefined;
	return { ticketId, routes: path.steps.map(step => step.route), remainingCost: path.cost };
}

function botTicketPlans(state: GameState, player: Player): BotTicketPlan[] {
	return player.tickets
		.filter(ticketId => !isTicketComplete(state, player.id, ticketId))
		.map(ticketId => shortestTicketPath(state, player, ticketId))
		.filter((plan): plan is BotTicketPlan => plan !== undefined)
		.sort((left, right) => {
			const cost = left.remainingCost - right.remainingCost;
			if (cost !== 0) return cost;
			const points = (getTicket(state, right.ticketId)?.points ?? 0) - (getTicket(state, left.ticketId)?.points ?? 0);
			return points || left.ticketId.localeCompare(right.ticketId);
		});
}

/** The unclaimed routes of the ticket a bot is building toward next. */
export function botPlannedRoutes(state: GameState, player: Player): Route[] {
	return botTicketPlans(state, player)[0]?.routes.filter(route => !state.claimedRoutes[route.id]) ?? [];
}

function availableBotRoutes(state: GameState, player: Player): Route[] {
	return gameMap(state).routes.filter(
		route =>
			!state.claimedRoutes[route.id] &&
			player.trains >= claimTrains(state, route) &&
			!hasParallelConflict(state, route, player.id),
	);
}

function claimableBotCommand(state: GameState, player: Player, routes: readonly Route[]): Command | undefined {
	const map = gameMap(state);
	const choice = routes
		.map(route => ({ route, paymentColor: paymentColorForRoute(player, route) }))
		.filter(
			(candidate): candidate is { route: Route; paymentColor: TrainColor } =>
				candidate.paymentColor !== undefined &&
				canClaimRoute(state, player.id, candidate.route.id, candidate.paymentColor) === null &&
				!map.mechanics.some(mechanic =>
					mechanic.botDeclinesClaim?.(
						state,
						player,
						candidate.route,
						claimPayment(candidate.route, player, candidate.paymentColor!),
					),
				),
		)
		.sort((left, right) => right.route.length - left.route.length || left.route.id.localeCompare(right.route.id))[0];
	if (!choice) return undefined;
	const claim: ClaimRouteCommand = {
		type: 'claim-route',
		playerId: player.id,
		routeId: choice.route.id,
		paymentColor: choice.paymentColor,
	};
	const options = Object.assign(
		{},
		...map.mechanics.map(mechanic => mechanic.botClaimOptions?.(state, player, choice.route, claim)),
	) as ClaimOptions;
	return Object.keys(options).length ? { ...claim, options } : claim;
}

function usefulRouteColor(state: GameState, player: Player, route: Route): TrainColor {
	if (route.color !== 'gray') return route.color;
	const faceUpCounts = Object.fromEntries(TRAIN_COLORS.map(color => [color, 0])) as Record<TrainColor, number>;
	for (const card of state.faceUpTrainCards) if (card !== 'locomotive') faceUpCounts[card] += 1;
	return [...TRAIN_COLORS].sort(
		(left, right) =>
			player.hand[right] + faceUpCounts[right] - (player.hand[left] + faceUpCounts[left]) || left.localeCompare(right),
	)[0]!;
}

function usefulFaceUpIndex(state: GameState, player: Player, routes: readonly Route[], firstDraw: boolean): number {
	if (firstDraw) {
		const locomotive = state.faceUpTrainCards.indexOf('locomotive');
		if (locomotive >= 0) return locomotive;
	}
	const colorScores = new Map<TrainColor, number>();
	for (const route of routes) {
		const color = usefulRouteColor(state, player, route);
		const missing = Math.max(1, route.length - player.hand[color] - player.hand.locomotive);
		colorScores.set(color, (colorScores.get(color) ?? 0) + missing);
	}
	return (
		state.faceUpTrainCards
			.map((card, index) => ({ index, score: card === 'locomotive' ? 0 : (colorScores.get(card) ?? 0) }))
			.filter(candidate => candidate.score > 0)
			.sort((left, right) => right.score - left.score || left.index - right.index)[0]?.index ?? -1
	);
}

function botTicketPick(state: GameState, player: Player, offer: readonly TicketId[], minimum: number): TicketId[] {
	const midGame = player.tickets.length > 0;
	const ranked = offer
		.map(ticketId => ({
			ticketId,
			points: getTicket(state, ticketId)?.points ?? 0,
			cost: shortestTicketPath(state, player, ticketId)?.remainingCost ?? Number.POSITIVE_INFINITY,
		}))
		.sort(
			(left, right) =>
				Number(right.cost === 0) - Number(left.cost === 0) ||
				Number(Number.isFinite(right.cost)) - Number(Number.isFinite(left.cost)) ||
				(midGame ? left.cost - right.cost : right.points - left.points),
		);
	const free = ranked.filter(candidate => candidate.cost === 0).length;
	return ranked.slice(0, Math.max(minimum, free)).map(candidate => candidate.ticketId);
}

function strategicCommand(state: GameState): Command | undefined {
	const top = topFrame(state);
	if (!top || top.t === 'game-over') return undefined;
	if (top.t === 'wait-opening-tickets') {
		const bot = state.players.find(player => player.isBot && state.openingTicketOffers[player.id]);
		if (!bot) return undefined;
		const offer = state.openingTicketOffers[bot.id]!;
		return {
			type: 'keep-opening-tickets',
			playerId: bot.id,
			ticketIds: botTicketPick(state, bot, offer, openingTicketMinimum(state, offer)),
		};
	}
	const player = currentPlayer(state);
	if (!player.isBot) return undefined;
	if (top.t === 'wait-ticket-selection') {
		return {
			type: 'keep-tickets',
			playerId: player.id,
			ticketIds: botTicketPick(state, player, top.ticketIds, top.minimum),
		};
	}
	const map = gameMap(state);
	for (const mechanic of map.mechanics) {
		const cmd = mechanic.chooseBotCommand?.(state, player);
		if (cmd) return cmd;
	}
	if (top.t !== 'wait-turn' && top.t !== 'wait-second-draw') return undefined;
	const firstDraw = top.t === 'wait-turn';

	const availableRoutes = availableBotRoutes(state, player);
	const ticketPlan = botTicketPlans(state, player)[0];
	const goalRoutes = ticketPlan
		? ticketPlan.routes.filter(route => !state.claimedRoutes[route.id])
		: map.mechanics.flatMap(mechanic => mechanic.botGoalRoutes?.(state, player) ?? []);
	const strategicRoutes = goalRoutes.length > 0 ? goalRoutes : availableRoutes;

	if (firstDraw) {
		const claim = claimableBotCommand(state, player, strategicRoutes);
		if (claim) return claim;
		if (goalRoutes.length === 0 && player.trains >= BOT_NEW_TICKET_MIN_TRAINS && state.destinationDeck.length > 0) {
			return { type: 'draw-destination-tickets', playerId: player.id };
		}
	}
	if (canDrawTrainCards(state)) {
		const index = usefulFaceUpIndex(state, player, strategicRoutes, firstDraw);
		if (index >= 0) return { type: 'draw-face-up', playerId: player.id, index };
		return { type: 'draw-train-deck', playerId: player.id };
	}
	if (firstDraw) {
		const fallback = claimableBotCommand(state, player, availableRoutes);
		if (fallback) return fallback;
		if (state.destinationDeck.length > 0) return { type: 'draw-destination-tickets', playerId: player.id };
		return { type: 'pass', playerId: player.id };
	}
	return undefined;
}

/** The move a bot makes now, or undefined when no bot is to move. Always a command `reject` accepts. */
export function chooseBotCommand(state: GameState): Command | undefined {
	const chosen = strategicCommand(state);
	if (!chosen) return undefined;
	if (reject(state, chosen) === null) return chosen;
	// A strategy that misjudged a rule falls back to the simplest legal moves so a bot never stalls the table.
	const playerId = chosen.playerId;
	const fallbacks: Command[] = [
		{ type: 'draw-train-deck', playerId },
		{ type: 'draw-destination-tickets', playerId },
		{ type: 'pass', playerId },
		...gameMap(state).mechanics.flatMap(mechanic => {
			const player = state.players.find(candidate => candidate.id === playerId)!;
			return mechanic.commandChoices?.(state, player) ?? [];
		}),
	];
	return fallbacks.find(cmd => reject(state, cmd) === null);
}

/** Plays bot moves until a human must act, the game ends or `maxActions` moves were made. */
export function playBotTurns(state: GameState, maxActions = 100): GameState {
	let next = state;
	for (let actions = 0; actions < maxActions; actions += 1) {
		const cmd = chooseBotCommand(next);
		if (!cmd) return next;
		const result = step(next, cmd);
		if (!result.ok) throw new Error(`A bot chose an illegal move: ${result.error}`);
		next = result.state;
	}
	return next;
}
