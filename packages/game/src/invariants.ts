import { TRAIN_CARDS, TRAIN_COLORS, type TicketId, type TrainCard } from './ids';
import { claimTrains, gameMap } from './rules';
import type { GameState } from './state';

/** Physical conservation and bounds problems in a state; empty when it is sound. */
export function violations(state: GameState): string[] {
	const problems: string[] = [];
	const map = gameMap(state);
	const playerIds = new Set(state.players.map(player => player.id));

	if (state.currentPlayerIndex < 0 || state.currentPlayerIndex >= state.players.length) {
		problems.push(`Current player index ${state.currentPlayerIndex} is out of bounds`);
	}
	if (state.faceUpTrainCards.length > 5) problems.push(`The market shows ${state.faceUpTrainCards.length} cards`);

	const cards: TrainCard[] = [...state.trainDeck, ...state.trainDiscard, ...state.faceUpTrainCards];
	for (const player of state.players) {
		for (const card of TRAIN_CARDS) {
			const count = player.hand[card];
			if (!Number.isInteger(count) || count < 0) problems.push(`${player.id} holds ${count} ${card} cards`);
			else for (let index = 0; index < count; index += 1) cards.push(card);
		}
	}
	for (const mechanic of map.mechanics) cards.push(...(mechanic.heldTrainCards?.(state) ?? []));
	const { perColor, locomotives } = map.rules.trainDeck;
	for (const card of TRAIN_CARDS) {
		const expected = card === 'locomotive' ? locomotives : perColor;
		const count = cards.filter(candidate => candidate === card).length;
		if (count !== expected) problems.push(`Train card conservation failed for ${card}: ${count} !== ${expected}`);
	}
	if (cards.length !== TRAIN_COLORS.length * perColor + locomotives) {
		problems.push(`Train card conservation failed: ${cards.length} cards in play`);
	}

	// Short tickets never leave the game; long tickets that were not dealt or kept stay in the box.
	const seen = new Map<TicketId, string>();
	const mark = (ticketId: TicketId, where: string) => {
		const before = seen.get(ticketId);
		if (before) problems.push(`Ticket ${ticketId} is in both ${before} and ${where}`);
		else seen.set(ticketId, where);
		if (!map.ticket(ticketId)) problems.push(`Unknown ticket ${ticketId} in ${where}`);
	};
	for (const ticketId of state.destinationDeck) mark(ticketId, 'the destination deck');
	for (const [playerId, offer] of Object.entries(state.openingTicketOffers)) {
		for (const ticketId of offer) mark(ticketId, `${playerId}'s opening offer`);
	}
	for (const player of state.players) for (const ticketId of player.tickets) mark(ticketId, `${player.id}'s tickets`);
	for (const frame of state.stack) {
		if (frame.t === 'wait-ticket-selection') for (const ticketId of frame.ticketIds) mark(ticketId, 'a ticket offer');
	}
	for (const ticket of map.tickets) {
		if (!ticket.long && !seen.has(ticket.id)) problems.push(`Ticket ${ticket.id} left the game`);
	}

	const used = new Map<string, number>();
	for (const [routeId, owner] of Object.entries(state.claimedRoutes)) {
		const route = map.route(routeId);
		if (!route) {
			problems.push(`Unknown claimed route ${routeId}`);
			continue;
		}
		if (!playerIds.has(owner)) problems.push(`Route ${routeId} is owned by unknown player ${owner}`);
		used.set(owner, (used.get(owner) ?? 0) + claimTrains(state, route));
	}
	for (const player of state.players) {
		if (!Number.isInteger(player.trains) || player.trains < 0)
			problems.push(`${player.id} has ${player.trains} trains`);
		const placed = used.get(player.id) ?? 0;
		if (player.trains + placed !== map.rules.trainsPerPlayer) {
			problems.push(
				`Train piece conservation failed for ${player.id}: ${player.trains} + ${placed} !== ${map.rules.trainsPerPlayer}`,
			);
		}
	}
	const groups = new Map<string, string[]>();
	for (const routeId of Object.keys(state.claimedRoutes)) {
		const group = map.route(routeId)?.parallelGroup;
		if (group) groups.set(group, [...(groups.get(group) ?? []), state.claimedRoutes[routeId]!]);
	}
	for (const [group, owners] of groups) {
		if (owners.length > map.parallelLimit(group, state.players.length)) {
			problems.push(`Parallel group ${group} has ${owners.length} claims`);
		}
		if (new Set(owners).size !== owners.length) problems.push(`A player claimed two tracks of ${group}`);
	}

	if (state.stack.length === 0) problems.push('The stack is empty');
	for (const mechanic of map.mechanics) problems.push(...(mechanic.checkInvariants?.(state) ?? []));
	return problems;
}
