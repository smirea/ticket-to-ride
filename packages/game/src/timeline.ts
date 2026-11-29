import { TRAIN_CARDS, type PlayerId, type RouteId, type TicketId, type TrainCard, type TrainColor } from './ids';
import type { MechanicEvent } from './mechanics/types';
import { completedTicketIds, currentPlayer, gameMap, phaseOf, playerById } from './rules';
import type { Command, EffectFrame, GameEvent, GameState, Phase } from './state';
import type { ProjectedGameEvent } from './view';

/*
 * Ordered cues for animating one transition. A cue's `private` part belongs to `playerId` alone, and
 * `projectCuesForViewer` removes it, and every `ownerOnly` cue, for everyone else.
 */
export type AnimationCue =
	| { cue: 'phase-change'; from: Phase['type']; to: Phase['type'] }
	| { cue: 'turn-start'; playerId: PlayerId }
	| { cue: 'card-drawn'; playerId: PlayerId; source: 'deck'; private?: { card: TrainCard } }
	| { cue: 'card-drawn'; playerId: PlayerId; source: 'face-up'; index: number; card: TrainCard }
	| { cue: 'market-reset'; discarded: TrainCard[] }
	| { cue: 'market-changed'; cards: TrainCard[] }
	| { cue: 'tickets-drawn'; playerId: PlayerId; count: number; private?: { ticketIds: TicketId[] } }
	| { cue: 'tickets-kept'; playerId: PlayerId; count: number; private?: { ticketIds: TicketId[] } }
	| {
			cue: 'route-claimed';
			playerId: PlayerId;
			routeId: RouteId;
			paymentColor: TrainColor;
			cars: number;
			locomotives: number;
			points: number;
	  }
	| { cue: 'ticket-completed'; playerId: PlayerId; ticketId: TicketId; ownerOnly: true }
	| { cue: 'final-round'; playerId: PlayerId }
	| { cue: 'game-over'; winnerIds: PlayerId[] }
	| { cue: 'mechanic-event'; playerId: PlayerId; event: ProjectedGameEvent; private?: { event: MechanicEvent } };

function drawnCard(before: GameState, after: GameState, playerId: PlayerId): TrainCard | undefined {
	const was = playerById(before, playerId)?.hand;
	const now = playerById(after, playerId)?.hand;
	if (!was || !now) return undefined;
	return TRAIN_CARDS.find(card => now[card] > was[card]);
}

function mechanicCue(after: GameState, event: MechanicEvent): AnimationCue {
	for (const mechanic of gameMap(after).mechanics) {
		const outsider = mechanic.projectEvent?.(event, '', after);
		if (outsider) {
			return {
				cue: 'mechanic-event',
				playerId: event.playerId,
				event: outsider,
				private: { event: structuredClone(event) },
			};
		}
	}
	return { cue: 'mechanic-event', playerId: event.playerId, event: structuredClone(event) };
}

function eventCue(before: GameState, after: GameState, cmd: Command, event: GameEvent): AnimationCue | undefined {
	switch (event.type) {
		case 'draw-train-deck': {
			const card = drawnCard(before, after, event.playerId);
			return { cue: 'card-drawn', playerId: event.playerId, source: 'deck', ...(card ? { private: { card } } : {}) };
		}
		case 'draw-face-up':
			return {
				cue: 'card-drawn',
				playerId: event.playerId,
				source: 'face-up',
				index: cmd.type === 'draw-face-up' ? cmd.index : -1,
				card: event.card,
			};
		case 'market-reset':
			return { cue: 'market-reset', discarded: [...event.discarded] };
		case 'draw-destination-tickets': {
			const top = after.stack.at(-1);
			const ticketIds = top?.t === 'wait-ticket-selection' ? [...top.ticketIds] : undefined;
			return {
				cue: 'tickets-drawn',
				playerId: event.playerId,
				count: event.count,
				...(ticketIds ? { private: { ticketIds } } : {}),
			};
		}
		case 'keep-tickets':
			return {
				cue: 'tickets-kept',
				playerId: event.playerId,
				count: event.count,
				private: { ticketIds: [...event.ticketIds] },
			};
		case 'claim-route':
			return {
				cue: 'route-claimed',
				playerId: event.playerId,
				routeId: event.routeId,
				paymentColor: event.paymentColor,
				cars: event.cars,
				locomotives: event.locomotives,
				points: event.points,
			};
		case 'final-round':
			return { cue: 'final-round', playerId: event.playerId };
		case 'game-over':
			return { cue: 'game-over', winnerIds: [...event.winnerIds] };
		case 'game-started':
		case 'pass':
		case 'note':
			return undefined;
		default:
			return mechanicCue(after, event as MechanicEvent);
	}
}

/** The cues of one transition, in the order a table would show them. */
export function buildAnimationCues(
	before: GameState,
	after: GameState,
	cmd: Command,
	trace: readonly EffectFrame[],
): AnimationCue[] {
	const cues: AnimationCue[] = [];
	const from = phaseOf(before).type;
	const to = phaseOf(after).type;
	if (from !== to) cues.push({ cue: 'phase-change', from, to });
	for (const event of after.events.slice(before.events.length)) {
		const cue = eventCue(before, after, cmd, event);
		if (cue) cues.push(cue);
	}
	if (before.faceUpTrainCards !== after.faceUpTrainCards) {
		const changed =
			before.faceUpTrainCards.length !== after.faceUpTrainCards.length ||
			before.faceUpTrainCards.some((card, index) => card !== after.faceUpTrainCards[index]);
		if (changed) cues.push({ cue: 'market-changed', cards: [...after.faceUpTrainCards] });
	}
	if (before.claimedRoutes !== after.claimedRoutes || before.mechanics !== after.mechanics) {
		for (const player of after.players) {
			const was = new Set(completedTicketIds(before, player.id));
			for (const ticketId of completedTicketIds(after, player.id)) {
				if (!was.has(ticketId) && playerById(before, player.id)?.tickets.includes(ticketId)) {
					cues.push({ cue: 'ticket-completed', playerId: player.id, ticketId, ownerOnly: true });
				}
			}
		}
	}
	if (trace.some(frame => frame.t === 'end-turn') && to === 'turn') {
		cues.push({ cue: 'turn-start', playerId: currentPlayer(after).id });
	}
	return cues;
}

/** The cues `viewerId` may see: other players' private parts and owner-only cues are removed. */
export function projectCuesForViewer(cues: readonly AnimationCue[], viewerId: PlayerId | null): AnimationCue[] {
	return cues.flatMap(cue => {
		const owner = 'playerId' in cue ? cue.playerId : undefined;
		if ('ownerOnly' in cue && owner !== viewerId) return [];
		if ('private' in cue && owner !== viewerId) {
			const { private: _, ...rest } = cue;
			return [rest as AnimationCue];
		}
		return [cue];
	});
}
