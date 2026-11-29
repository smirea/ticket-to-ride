import { isTrainCard, isTrainColor, type PlayerId, type TrainCard, type TrainHand } from '../ids';
import { routeName } from '../events';
import { canDrawTrainCards, completeClaim, currentPlayer, gameMap, takeTrainDeckCard } from '../rules';
import { emitFrames, popFrame } from '../stack';
import type { ClaimRouteCommand, Player } from '../state';
import { intIn, isRecord } from './parse';
import { defineCommand, type ClaimPayment, type Mechanic, type MechanicFrame } from './types';

declare module './types' {
	interface MechanicFrameMap {
		'wait-tunnel': {
			playerId: PlayerId;
			claim: ClaimRouteCommand;
			payment: ClaimPayment;
			revealed: TrainCard[];
			extra: number;
		};
	}
	interface MechanicCommandMap {
		'pay-tunnel': { locomotives: number };
		'abandon-tunnel': {};
	}
	interface MechanicEventMap {
		'tunnel-reveal': { routeId: string; revealed: TrainCard[]; extra: number };
		'abandon-tunnel': { routeId: string };
	}
}

export type TunnelFrame = Extract<MechanicFrame, { t: 'wait-tunnel' }>;

// A claim paid only with locomotives is matched only by revealed locomotives.
export function tunnelExtra(payment: ClaimPayment, revealed: readonly TrainCard[]): number {
	return revealed.filter(card => card === 'locomotive' || (payment.cars > 0 && card === payment.color)).length;
}

// The whole payment once a tunnel's extra cost is added, or why it cannot be paid.
export function tunnelPayment(frame: TunnelFrame, player: Player, locomotives: number): ClaimPayment | string {
	return tunnelPaymentForHand(frame, player.hand, locomotives);
}

export function tunnelPaymentForHand(frame: TunnelFrame, hand: TrainHand, locomotives: number): ClaimPayment | string {
	const { payment, extra } = frame;
	if (!Number.isInteger(locomotives) || locomotives < 0 || locomotives > extra) return 'Invalid locomotive count.';
	if (payment.cars === 0 && locomotives !== extra) return 'A tunnel claimed with locomotives needs locomotives.';
	const total = {
		...payment,
		cars: payment.cars + extra - locomotives,
		locomotives: payment.locomotives + locomotives,
	};
	if (hand[total.color] < total.cars || hand.locomotive < total.locomotives) {
		return 'Not enough matching cards for the tunnel.';
	}
	return total;
}

function tunnelFrame(state: { stack: readonly { t: string }[] }): TunnelFrame | undefined {
	const top = state.stack.at(-1);
	return top?.t === 'wait-tunnel' ? (top as TunnelFrame) : undefined;
}

function copyFrame(frame: TunnelFrame): TunnelFrame {
	return JSON.parse(JSON.stringify(frame)) as TunnelFrame;
}

export const tunnels: Mechanic = {
	id: 'tunnels',
	waitFrames: ['wait-tunnel'],
	eventTypes: ['tunnel-reveal', 'abandon-tunnel'],
	interceptClaim(draft, claim, payment) {
		const route = gameMap(draft).route(claim.routeId)!;
		if (!route.spec.tunnel) return false;
		const revealed: TrainCard[] = [];
		for (let index = 0; index < route.spec.tunnel.reveal; index += 1) {
			const card = takeTrainDeckCard(draft);
			if (card) revealed.push(card);
		}
		const extra = tunnelExtra(payment, revealed);
		const player = currentPlayer(draft);
		draft.events.push({
			type: 'tunnel-reveal',
			playerId: player.id,
			turnNumber: draft.turnNumber,
			routeId: route.id,
			revealed: [...revealed],
			extra,
		});
		if (extra > 0) {
			emitFrames(
				draft.stack,
				{ t: 'wait-tunnel', playerId: player.id, claim, payment, revealed, extra },
				{ t: 'end-turn' },
			);
			return true;
		}
		draft.trainDiscard.push(...revealed);
		completeClaim(draft, claim, payment);
		emitFrames(draft.stack, { t: 'end-turn' });
		return true;
	},
	commands: {
		'pay-tunnel': defineCommand<'pay-tunnel'>({
			timing: 'frame',
			frames: ['wait-tunnel'],
			parse(raw) {
				const locomotives = intIn(raw.locomotives, 0, 16);
				return locomotives === undefined ? 'locomotives must be an integer from 0 to 16.' : { locomotives };
			},
			check(state, cmd) {
				const total = tunnelPayment(tunnelFrame(state)!, currentPlayer(state), cmd.locomotives);
				return typeof total === 'string' ? total : null;
			},
			apply(draft, cmd) {
				const frame = copyFrame(popFrame(draft.stack) as TunnelFrame);
				const total = tunnelPayment(frame, currentPlayer(draft), cmd.locomotives) as ClaimPayment;
				draft.trainDiscard.push(...frame.revealed);
				completeClaim(draft, frame.claim, total);
			},
		}),
		'abandon-tunnel': defineCommand<'abandon-tunnel'>({
			timing: 'frame',
			frames: ['wait-tunnel'],
			parse: () => ({}),
			check: () => null,
			apply(draft) {
				const frame = copyFrame(popFrame(draft.stack) as TunnelFrame);
				draft.trainDiscard.push(...frame.revealed);
				draft.events.push({
					type: 'abandon-tunnel',
					playerId: frame.playerId,
					turnNumber: draft.turnNumber,
					routeId: frame.claim.routeId,
				});
			},
		}),
	},
	heldTrainCards(state) {
		return state.stack.flatMap(frame => (frame.t === 'wait-tunnel' ? (frame as TunnelFrame).revealed : []));
	},
	validateFrame(frame, state) {
		const map = gameMap(state);
		const claim = frame.claim;
		const payment = frame.payment;
		if (!isRecord(claim) || claim.type !== 'claim-route' || typeof claim.routeId !== 'string') return 'bad claim';
		const route = map.route(claim.routeId);
		if (!route?.spec.tunnel) return 'the claim is not a tunnel';
		if (claim.playerId !== frame.playerId || frame.playerId !== currentPlayer(state).id) return 'bad player';
		if (!isRecord(payment) || !isTrainColor(payment.color) || payment.color !== claim.paymentColor)
			return 'bad payment';
		const cars = intIn(payment.cars, 0, route.length);
		const locomotives = intIn(payment.locomotives, 0, route.length);
		if (cars === undefined || locomotives === undefined || cars + locomotives !== route.length) return 'bad payment';
		if (!Array.isArray(frame.revealed) || frame.revealed.length > route.spec.tunnel.reveal) return 'bad reveal';
		if (!frame.revealed.every(isTrainCard)) return 'bad reveal';
		const extra = tunnelExtra(payment as unknown as ClaimPayment, frame.revealed as TrainCard[]);
		if (frame.extra !== extra || extra === 0) return 'bad extra cost';
		const keys = Object.keys(frame).sort().join();
		return keys === 'claim,extra,payment,playerId,revealed,t' ? undefined : 'unknown fields';
	},
	commandChoices(state, player) {
		const frame = tunnelFrame(state);
		if (!frame) return [];
		return [
			...Array.from({ length: frame.extra + 1 }, (_, locomotives) => ({
				type: 'pay-tunnel' as const,
				playerId: player.id,
				locomotives,
			})),
			{ type: 'abandon-tunnel', playerId: player.id },
		];
	},
	botDeclinesClaim(state, player, route, payment) {
		if (!route.spec.tunnel || !canDrawTrainCards(state)) return false;
		const spareColor = payment.cars > 0 ? player.hand[payment.color] - payment.cars : 0;
		return spareColor + player.hand.locomotive - payment.locomotives < 1;
	},
	chooseBotCommand(state, player) {
		const frame = tunnelFrame(state);
		if (!frame) return undefined;
		const spareColor = frame.payment.cars > 0 ? player.hand[frame.payment.color] - frame.payment.cars : 0;
		const locomotives = Math.max(0, frame.extra - spareColor);
		return typeof tunnelPayment(frame, player, locomotives) === 'string'
			? { type: 'abandon-tunnel', playerId: player.id }
			: { type: 'pay-tunnel', playerId: player.id, locomotives };
	},
	describeEvent(event, state) {
		if (event.type === 'tunnel-reveal') {
			const cost =
				event.extra === 0 ? 'no extra cards' : `${event.extra} extra ${event.extra === 1 ? 'card' : 'cards'}`;
			return `dug into the ${routeName(state, event.routeId)} tunnel: ${cost}`;
		}
		if (event.type === 'abandon-tunnel') return `gave up the ${routeName(state, event.routeId)} tunnel`;
		return undefined;
	},
};
