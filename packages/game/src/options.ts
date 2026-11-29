import { reject } from './engine';
import { routeName } from './events';
import { TRAIN_COLORS, type PlayerId, type RouteId, type TicketId, type TrainColor } from './ids';
import type { ClaimOptions } from './mechanics/types';
import { gameMap, playerById, topFrame } from './rules';
import type { ClaimRouteCommand, Command, GameState } from './state';

export type OptionCategory = 'tickets' | 'draw' | 'claim' | 'mechanic' | 'pass';

export interface OptionItem {
	key: string;
	label: string;
	category: OptionCategory;
	command: Command;
}

export interface RoutePayment {
	paymentColor: TrainColor;
	cars: number;
	locomotives: number;
}

function subsets<T>(items: readonly T[], minimum: number): T[][] {
	const out: T[][] = [];
	for (let mask = 0; mask < 1 << items.length; mask += 1) {
		const picked = items.filter((_, index) => (mask & (1 << index)) !== 0);
		if (picked.length >= minimum) out.push(picked);
	}
	return out.sort((left, right) => left.length - right.length);
}

/**
 * The legal ways to pay for a route, fewest locomotives first per color. With `includeExtraLocomotives`, every
 * affordable count of extra locomotives is listed too; otherwise each color offers only its least-wild payment.
 */
export function routePayments(
	state: GameState,
	playerId: PlayerId,
	routeId: RouteId,
	claimOptions?: ClaimOptions,
	settings: { includeExtraLocomotives?: boolean } = {},
): RoutePayment[] {
	const route = gameMap(state).route(routeId);
	const player = playerById(state, playerId);
	if (!route || !player) return [];
	const colors = route.color === 'gray' ? TRAIN_COLORS : [route.color];
	return colors.flatMap(paymentColor => {
		const payments: RoutePayment[] = [];
		for (let locomotives = route.locomotives; locomotives <= route.length; locomotives += 1) {
			const cmd: ClaimRouteCommand = {
				type: 'claim-route',
				playerId,
				routeId,
				paymentColor,
				locomotives,
				...(claimOptions ? { options: claimOptions } : {}),
			};
			if (reject(state, cmd) !== null) continue;
			payments.push({ paymentColor, cars: route.length - locomotives, locomotives });
			if (!settings.includeExtraLocomotives) break;
		}
		return payments;
	});
}

/** Routes the player could claim right now with some payment. */
export function legalRoutes(state: GameState, playerId: PlayerId): RouteId[] {
	return gameMap(state)
		.routes.filter(route => !state.claimedRoutes[route.id] && routePayments(state, playerId, route.id).length > 0)
		.map(route => route.id);
}

function claimItems(state: GameState, playerId: PlayerId): OptionItem[] {
	const map = gameMap(state);
	const player = playerById(state, playerId)!;
	const out: OptionItem[] = [];
	for (const routeId of legalRoutes(state, playerId)) {
		const route = map.route(routeId)!;
		for (const payment of routePayments(state, playerId, routeId, undefined, { includeExtraLocomotives: true })) {
			const claim: ClaimRouteCommand = {
				type: 'claim-route',
				playerId,
				routeId,
				paymentColor: payment.paymentColor,
				locomotives: payment.locomotives,
			};
			const variants: (ClaimOptions | undefined)[] = [
				undefined,
				...map.mechanics.flatMap(mechanic => mechanic.claimOptionChoices?.(state, player, route, claim) ?? []),
			];
			for (const options of variants) {
				const command = options ? { ...claim, options } : claim;
				if (reject(state, command) !== null) continue;
				const suffix = options ? ` ${JSON.stringify(options)}` : '';
				out.push({
					key: `claim:${routeId}:${payment.paymentColor}:${payment.locomotives}${suffix}`,
					label: `Claim ${routeName(state, routeId)} with ${payment.cars} ${payment.paymentColor} + ${payment.locomotives} locomotives${suffix}`,
					category: 'claim',
					command,
				});
			}
		}
	}
	return out;
}

/** Every legal command for `playerId` right now; each one passes `reject`. */
export function optionsFor(state: GameState, playerId: PlayerId): OptionItem[] {
	const player = playerById(state, playerId);
	const top = topFrame(state);
	if (!player || !top) return [];
	const candidates: OptionItem[] = [];
	const offer = state.openingTicketOffers[playerId];
	if (top.t === 'wait-opening-tickets' && offer) {
		const minimum = Math.min(gameMap(state).rules.openingTickets.keep, offer.length);
		for (const ticketIds of subsets(offer, minimum)) {
			candidates.push({
				key: `keep-opening:${ticketIds.join(',')}`,
				label: `Keep ${ticketIds.join(', ')}`,
				category: 'tickets',
				command: { type: 'keep-opening-tickets', playerId, ticketIds },
			});
		}
	}
	if (top.t === 'wait-ticket-selection' && top.playerId === playerId) {
		for (const ticketIds of subsets<TicketId>(top.ticketIds, top.minimum)) {
			candidates.push({
				key: `keep:${ticketIds.join(',')}`,
				label: `Keep ${ticketIds.join(', ')}`,
				category: 'tickets',
				command: { type: 'keep-tickets', playerId, ticketIds },
			});
		}
	}
	candidates.push(
		{
			key: 'tickets',
			label: 'Draw destination tickets',
			category: 'tickets',
			command: { type: 'draw-destination-tickets', playerId },
		},
		{
			key: 'draw:deck',
			label: 'Draw from the train deck',
			category: 'draw',
			command: { type: 'draw-train-deck', playerId },
		},
		...state.faceUpTrainCards.map((card, index) => ({
			key: `draw:face-up:${index}`,
			label: `Draw the face-up ${card} card`,
			category: 'draw' as const,
			command: { type: 'draw-face-up' as const, playerId, index },
		})),
		{ key: 'pass', label: 'Pass', category: 'pass', command: { type: 'pass', playerId } },
	);
	for (const mechanic of gameMap(state).mechanics) {
		for (const command of mechanic.commandChoices?.(state, player) ?? []) {
			candidates.push({
				key: `${command.type}:${JSON.stringify(command)}`,
				label: command.type,
				category: 'mechanic',
				command,
			});
		}
	}
	const legal = candidates.filter(item => reject(state, item.command) === null);
	if (top.t === 'wait-turn' && player.id === state.players[state.currentPlayerIndex]?.id)
		legal.push(...claimItems(state, playerId));
	return legal;
}
