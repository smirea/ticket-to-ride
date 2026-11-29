import { reject } from './engine';
import { emptyHand, type CityId, type PlayerId, type RouteId, type TrainColor } from './ids';
import { getGameMap } from './maps';
import type { DestinationTicket, Route } from './maps/types';
import { bulletTrackPlaces, claimsAsBulletTrain, type BulletTrainState } from './mechanics/bullet-trains';
import { mandalaTicketIds } from './mechanics/mandalas';
import { playerStations, stationBorrowings } from './mechanics/stations';
import { availableCompanies, bestShareChoice, shareChoices, type ShareChoice } from './mechanics/stocks';
import { doublingTerms, spareLocomotives, type DoublingTerms, type TerrainHand } from './mechanics/terrain-cards';
import type { ClaimOptions, MechanicStates } from './mechanics/types';
import { routePayments, type RoutePayment } from './options';
import {
	claimScore,
	claimTrains,
	hasParallelConflict,
	playerById,
	routeScore,
	shortestTicketConnection,
	ticketNetwork,
} from './rules';
import { SAVE_VERSION, type Command, type EffectFrame, type GameState } from './state';
import type { PlayerView } from './view';

/*
 * Rule queries for a client that holds only a `PlayerView`. Each one runs the engine's own rule on a state rebuilt
 * from the view, so the UI never re-implements a rule.
 *
 * The rebuilt state answers questions about the viewer's moves exactly as the real one would: everything those
 * rules read is public or the viewer's own. Hidden piles hold stand-in entries of the right size, because rules
 * read only how many cards they hold, and other players' hands are empty. It must never be stepped, saved or shown.
 */
const rebuilt = new WeakMap<PlayerView, GameState>();

function stackOf(view: PlayerView): EffectFrame[] {
	const phase = view.phase;
	switch (phase.type) {
		case 'opening-tickets':
			return [{ t: 'wait-turn' }, { t: 'wait-opening-tickets' }];
		case 'turn':
			return phase.drawsTaken === 0 ? [{ t: 'wait-turn' }] : [{ t: 'end-turn' }, { t: 'wait-second-draw' }];
		case 'ticket-selection':
			return [
				{ t: 'end-turn' },
				{
					t: 'wait-ticket-selection',
					playerId: phase.playerId,
					ticketIds: phase.playerId === view.viewerId ? [...(view.self?.ticketOffer ?? [])] : [],
					minimum: phase.minimum,
				},
			];
		case 'mechanic':
			return [{ t: 'end-turn' }, structuredClone(phase.frame)];
		case 'game-over':
			return [{ t: 'game-over', winnerIds: [...phase.winnerIds] }];
	}
}

function rulesState(view: PlayerView): GameState {
	const known = rebuilt.get(view);
	if (known) return known;
	const map = getGameMap(view.mapId);
	const self = view.self;
	const mechanics: Record<string, unknown> = {};
	for (const mechanic of map.mechanics) {
		if (mechanic.stateFromView && view.mechanics[mechanic.id as keyof typeof view.mechanics] !== undefined) {
			mechanics[mechanic.id] = mechanic.stateFromView(view);
		}
	}
	const state: GameState = {
		version: SAVE_VERSION,
		mapId: view.mapId,
		seed: 'view',
		rng: { state: 0 },
		stack: stackOf(view),
		players: view.players.map(player => ({
			id: player.id,
			name: player.name,
			color: player.color,
			isBot: player.isBot,
			score: player.score,
			trains: player.trains,
			hand: player.id === self?.id ? { ...self.hand } : emptyHand(),
			tickets: player.id === self?.id ? [...self.tickets] : [...(player.tickets ?? [])],
		})),
		currentPlayerIndex: Math.max(
			0,
			view.players.findIndex(player => player.id === view.currentPlayerId),
		),
		turnNumber: view.turnNumber,
		trainDeck: Array(view.trainDeckCount).fill('locomotive'),
		trainDiscard: Array(view.trainDiscardCount).fill('locomotive'),
		faceUpTrainCards: [...view.faceUpTrainCards],
		destinationDeck: Array(view.destinationDeckCount).fill(''),
		openingTicketOffers: Object.fromEntries(
			view.openingPendingPlayerIds.map(id => [id, id === self?.id ? [...(self.openingOffer ?? [])] : []]),
		),
		claimedRoutes: { ...view.claimedRoutes },
		mechanics: mechanics as MechanicStates,
		events: [],
		finalRound: view.finalRound ? { ...view.finalRound } : null,
		finalResults: view.finalResults ? structuredClone(view.finalResults) : null,
		history: [],
	};
	rebuilt.set(view, state);
	return state;
}

function viewer(view: PlayerView): PlayerId {
	if (!view.viewerId) throw new Error('A spectator has no moves.');
	return view.viewerId;
}

/** `reject` for a move of the viewer: null when the engine would accept it now. */
export function viewReject(view: PlayerView, cmd: Command): string | null {
	if (!view.viewerId || cmd.playerId !== view.viewerId) return 'That move is not yours.';
	return reject(rulesState(view), cmd);
}

/** `routePayments` for the viewer. */
export function viewRoutePayments(
	view: PlayerView,
	routeId: RouteId,
	claimOptions?: ClaimOptions,
	settings: { includeExtraLocomotives?: boolean } = {},
): RoutePayment[] {
	if (!view.viewerId) return [];
	return routePayments(rulesState(view), view.viewerId, routeId, claimOptions, settings);
}

export function viewRouteScore(view: PlayerView, route: Route): number {
	return routeScore(rulesState(view), route);
}

export function viewClaimScore(view: PlayerView, route: Route, options: ClaimOptions = {}): number {
	return claimScore(rulesState(view), route, options);
}

export function viewClaimTrains(view: PlayerView, route: Route): number {
	return claimTrains(rulesState(view), route);
}

/** Whether the viewer is kept off this route by its parallel routes. */
export function viewHasParallelConflict(view: PlayerView, route: Route): boolean {
	return hasParallelConflict(rulesState(view), route, view.viewerId ?? '');
}

/**
 * The routes a player travels on for tickets. Other players borrow routes through their stations by their tickets,
 * so before the game ends only the viewer's network is complete.
 */
export function viewTicketNetwork(view: PlayerView, playerId: PlayerId = viewer(view)): Route[] {
	return ticketNetwork(rulesState(view), playerId);
}

export function viewShortestTicketConnection(
	view: PlayerView,
	ticket: Pick<DestinationTicket, 'cityA' | 'cityB'>,
	playerId: PlayerId = viewer(view),
): { routeId: RouteId; reverse: boolean }[] {
	return shortestTicketConnection(rulesState(view), playerId, ticket);
}

// Stations

export function viewStationOwners(view: PlayerView): Record<CityId, PlayerId> {
	return view.mechanics.stations?.cities ?? {};
}

export function viewPlayerStations(view: PlayerView, playerId: PlayerId): CityId[] {
	return playerStations(rulesState(view), playerId);
}

/** The cards the player's next station costs, or undefined once every station is built. */
export function viewNextStationCost(view: PlayerView, playerId: PlayerId): number | undefined {
	const costs = getGameMap(view.mapId).rules.mechanics.stations?.costs ?? [];
	return costs[viewPlayerStations(view, playerId).length];
}

export function viewStationsLeft(view: PlayerView, playerId: PlayerId): number {
	const costs = getGameMap(view.mapId).rules.mechanics.stations?.costs ?? [];
	return costs.length - viewPlayerStations(view, playerId).length;
}

/** Null when the viewer may build a station there now with these cards, otherwise why not. */
export function viewCanBuildStation(
	view: PlayerView,
	cityId: CityId,
	paymentColor: TrainColor,
	locomotives: number,
): string | null {
	return viewReject(view, { type: 'build-station', playerId: viewer(view), cityId, paymentColor, locomotives });
}

/** The opponent routes a player's stations borrow; final, and known for every player, once the game is over. */
export function viewStationBorrowings(view: PlayerView, playerId: PlayerId): Route[] {
	return stationBorrowings(rulesState(view), playerId);
}

export { stationPaymentForHand } from './mechanics/stations';
export { tunnelPaymentForHand } from './mechanics/tunnels';

// Stock shares

export function viewHasDummy(view: PlayerView): boolean {
	return view.mechanics.stocks?.dummy !== undefined;
}

export function viewAvailableCompanies(
	view: PlayerView,
	route: Route,
	taken: Record<string, number> = view.mechanics.stocks?.taken ?? {},
): string[] {
	return availableCompanies(rulesState(view), route, taken);
}

export function viewShareChoices(view: PlayerView, route: Route, fixed: ClaimOptions = {}): ShareChoice[] {
	return shareChoices(rulesState(view), route, fixed);
}

/** The share pick the engine makes for the viewer when the claim leaves it open, judged on what the viewer sees. */
export function viewBestShareChoice(view: PlayerView, route: Route, fixed: ClaimOptions = {}): ShareChoice {
	const state = rulesState(view);
	return bestShareChoice(state, playerById(state, viewer(view))!, route, fixed);
}

export function viewShareCount(view: PlayerView, playerId: PlayerId): number {
	return view.mechanics.stocks?.shareCounts[playerId] ?? 0;
}

export function viewDummyShareCount(view: PlayerView): number {
	return view.mechanics.stocks?.dummy?.count ?? 0;
}

// Terrain cards

export function viewTerrainHand(view: PlayerView, playerId: PlayerId): TerrainHand {
	return view.mechanics['terrain-cards']?.held[playerId] ?? { desert: 0, jungle: 0, mountain: 0 };
}

export function viewDoublingTerms(view: PlayerView, route: Route): DoublingTerms {
	return doublingTerms(rulesState(view), viewer(view), route);
}

/** Locomotives the viewer has left once the train payment for this claim is made. */
export function viewSpareLocomotives(
	view: PlayerView,
	route: Route,
	paymentColor: TrainColor,
	locomotives?: number,
): number {
	const state = rulesState(view);
	return spareLocomotives(playerById(state, viewer(view))!, route, paymentColor, locomotives);
}

// Bullet trains

export function viewBulletTrains(view: PlayerView): BulletTrainState {
	return view.mechanics['bullet-trains'] ?? { supply: 0, progress: {}, routes: [] };
}

export function viewClaimsAsBulletTrain(view: PlayerView, route: Route): boolean {
	return claimsAsBulletTrain(rulesState(view), route);
}

export function viewBulletTrackPlaces(view: PlayerView): ReturnType<typeof bulletTrackPlaces> {
	return bulletTrackPlaces(rulesState(view));
}

// Mandalas

/** The player's tickets joined by two separate paths; other players' only once the game is over. */
export function viewMandalaTicketIds(view: PlayerView, playerId: PlayerId = viewer(view)) {
	return mandalaTicketIds(rulesState(view), playerId);
}
