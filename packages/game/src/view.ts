import type { MapId, PlayerColor, PlayerId, RouteId, TicketId, TrainCard, TrainHand } from './ids';
import type { MechanicEvent, MechanicFrame, MechanicViews } from './mechanics/types';
import { reject } from './engine';
import { completedTicketIds, currentPlayer, gameMap, isGameOver, phaseOf, playerById } from './rules';
import type { CoreEvent, FinalPlayerResult, FinalRound, GameEvent, GameState } from './state';

export type ViewPhase =
	| { type: 'opening-tickets' }
	| { type: 'turn'; drawsTaken: 0 | 1 }
	// Only the chooser sees the offered tickets, in `SelfPlayerView.ticketOffer`.
	| { type: 'ticket-selection'; playerId: PlayerId; ticketOfferCount: number; minimum: number }
	| { type: 'mechanic'; frame: MechanicFrame }
	| { type: 'game-over'; winnerIds: PlayerId[] };

export interface PublicPlayerView {
	id: PlayerId;
	name: string;
	color: PlayerColor;
	isBot: boolean;
	score: number;
	trains: number;
	handCount: number;
	ticketCount: number;
	completedTicketCount: number;
	// Every ticket, revealed once the game is over.
	tickets?: TicketId[];
}

export interface SelfPlayerView {
	id: PlayerId;
	hand: TrainHand;
	tickets: TicketId[];
	completedTickets: TicketId[];
	// The opening tickets still to choose from, until this player keeps some.
	openingOffer: TicketId[] | null;
	// Tickets drawn this turn and still to choose from.
	ticketOffer: TicketId[] | null;
}

export type ProjectedCoreEvent =
	| Exclude<CoreEvent, { type: 'keep-tickets' }>
	| (Omit<Extract<CoreEvent, { type: 'keep-tickets' }>, 'ticketIds'> & { ticketIds?: TicketId[] });
export type ProjectedGameEvent = ProjectedCoreEvent | MechanicEvent;

export interface LegalHints {
	canDrawTrainCards: boolean;
	canDrawFaceUpIndices: number[];
	canDrawTickets: boolean;
	// Nothing else is legal, so the viewer may only pass.
	mustPass: boolean;
}

export interface PlayerView {
	mapId: MapId;
	// Null for a spectator who is not seated.
	viewerId: PlayerId | null;
	phase: ViewPhase;
	turnNumber: number;
	currentPlayerId: PlayerId;
	players: PublicPlayerView[];
	self: SelfPlayerView | null;
	faceUpTrainCards: TrainCard[];
	trainDeckCount: number;
	trainDiscardCount: number;
	destinationDeckCount: number;
	openingPendingPlayerIds: PlayerId[];
	claimedRoutes: Record<RouteId, PlayerId>;
	finalRound: FinalRound | null;
	finalResults: FinalPlayerResult[] | null;
	mechanics: MechanicViews;
	events: ProjectedGameEvent[];
	legal: LegalHints;
}

function viewPhase(state: GameState): ViewPhase {
	const phase = phaseOf(state);
	if (phase.type !== 'ticket-selection') return structuredClone(phase);
	return {
		type: 'ticket-selection',
		playerId: phase.playerId,
		ticketOfferCount: phase.ticketIds.length,
		minimum: phase.minimum,
	};
}

/** An event as `viewerId` may see it: private picks of other players are removed. */
export function projectEvent(state: GameState, event: GameEvent, viewerId: PlayerId | null): ProjectedGameEvent {
	if (event.type === 'keep-tickets') {
		if (event.playerId === viewerId || isGameOver(state)) return structuredClone(event);
		const { ticketIds: _, ...rest } = event;
		return rest;
	}
	for (const mechanic of gameMap(state).mechanics) {
		const projected = mechanic.projectEvent?.(event as MechanicEvent, viewerId ?? '', state);
		if (projected) return structuredClone(projected);
	}
	return structuredClone(event);
}

function legalHints(state: GameState, viewerId: PlayerId | null): LegalHints {
	if (!viewerId || !playerById(state, viewerId)) {
		return { canDrawTrainCards: false, canDrawFaceUpIndices: [], canDrawTickets: false, mustPass: false };
	}
	const legal = (cmd: Parameters<typeof reject>[1]) => reject(state, cmd) === null;
	return {
		canDrawTrainCards: legal({ type: 'draw-train-deck', playerId: viewerId }),
		canDrawFaceUpIndices: state.faceUpTrainCards.flatMap((_, index) =>
			legal({ type: 'draw-face-up', playerId: viewerId, index }) ? [index] : [],
		),
		canDrawTickets: legal({ type: 'draw-destination-tickets', playerId: viewerId }),
		mustPass: legal({ type: 'pass', playerId: viewerId }),
	};
}

/**
 * Everything `viewerId` may see. Deck orders, the seed and generator, other players' hands, tickets and offers
 * never appear; counts stand in for them.
 */
export function viewFor(state: GameState, viewerId: PlayerId | null): PlayerView {
	const map = gameMap(state);
	const over = isGameOver(state);
	const top = state.stack.at(-1);
	const viewer = viewerId ? playerById(state, viewerId) : undefined;
	const mechanics: Record<string, unknown> = {};
	for (const mechanic of map.mechanics) {
		const projected = mechanic.projectView?.(state, viewerId ?? '');
		if (projected !== undefined) mechanics[mechanic.id] = projected;
	}
	return {
		mapId: state.mapId,
		viewerId: viewer ? viewer.id : null,
		phase: viewPhase(state),
		turnNumber: state.turnNumber,
		currentPlayerId: currentPlayer(state).id,
		players: state.players.map(player => ({
			id: player.id,
			name: player.name,
			color: player.color,
			isBot: player.isBot,
			score: player.score,
			trains: player.trains,
			handCount: Object.values(player.hand).reduce((sum, count) => sum + count, 0),
			ticketCount: player.tickets.length,
			completedTicketCount: completedTicketIds(state, player.id).length,
			...(over ? { tickets: [...player.tickets] } : {}),
		})),
		self: viewer
			? {
					id: viewer.id,
					hand: { ...viewer.hand },
					tickets: [...viewer.tickets],
					completedTickets: completedTicketIds(state, viewer.id),
					openingOffer: state.openingTicketOffers[viewer.id] ? [...state.openingTicketOffers[viewer.id]!] : null,
					ticketOffer: top?.t === 'wait-ticket-selection' && top.playerId === viewer.id ? [...top.ticketIds] : null,
				}
			: null,
		faceUpTrainCards: [...state.faceUpTrainCards],
		trainDeckCount: state.trainDeck.length,
		trainDiscardCount: state.trainDiscard.length,
		destinationDeckCount: state.destinationDeck.length,
		openingPendingPlayerIds: state.players
			.filter(player => state.openingTicketOffers[player.id])
			.map(player => player.id),
		claimedRoutes: { ...state.claimedRoutes },
		finalRound: state.finalRound ? { ...state.finalRound } : null,
		finalResults: state.finalResults ? structuredClone(state.finalResults) : null,
		mechanics: mechanics as MechanicViews,
		events: state.events.map(event => projectEvent(state, event, viewer ? viewer.id : null)),
		legal: legalHints(state, viewer ? viewer.id : null),
	};
}
