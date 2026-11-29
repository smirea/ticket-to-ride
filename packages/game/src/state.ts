import type { MapId, PlayerColor, PlayerId, RouteId, TicketId, TrainCard, TrainColor, TrainHand } from './ids';
import type {
	ClaimOptions,
	MechanicCommand,
	MechanicEvent,
	MechanicFrame,
	MechanicStates,
	ScoreLine,
} from './mechanics/types';
import type { RngState } from './rng';

export const SAVE_VERSION = 6;

export interface Player {
	id: PlayerId;
	name: string;
	color: PlayerColor;
	isBot: boolean;
	// Route points during play; the final score once the game is over.
	score: number;
	trains: number;
	hand: TrainHand;
	tickets: TicketId[];
}

export interface FinalRound {
	triggeredBy: PlayerId;
	turnsRemaining: number;
}

export interface FinalPlayerResult {
	playerId: PlayerId;
	routePoints: number;
	ticketPoints: number;
	completedTickets: number;
	longestPath: number;
	longestRouteBonus: number;
	bonuses: ScoreLine[];
	finalScore: number;
	rank: number;
}

/*
 * `GameState.stack` holds the execution state. Wait frames need a command; the rest run on their own inside
 * `resolveStack` until a wait frame is on top again.
 */
export type CoreWaitFrame =
	// Every player with an entry in `openingTicketOffers` may keep tickets, in any order.
	| { t: 'wait-opening-tickets' }
	| { t: 'wait-turn' }
	// The current player took one train card that was not a face-up locomotive.
	| { t: 'wait-second-draw' }
	| { t: 'wait-ticket-selection'; playerId: PlayerId; ticketIds: TicketId[]; minimum: number }
	| { t: 'game-over'; winnerIds: PlayerId[] };
export type CoreAutoFrame = { t: 'refill-market' } | { t: 'end-turn' } | { t: 'finalize-game' };
export type CoreFrame = CoreWaitFrame | CoreAutoFrame;
export type EffectFrame = CoreFrame | MechanicFrame;

export type Phase =
	| { type: 'opening-tickets' }
	| { type: 'turn'; drawsTaken: 0 | 1 }
	| { type: 'ticket-selection'; playerId: PlayerId; ticketIds: TicketId[]; minimum: number }
	// A mechanic's own wait frame, always owned by the current player.
	| { type: 'mechanic'; frame: MechanicFrame }
	| { type: 'game-over'; winnerIds: PlayerId[] };

type PlayerEvent = { playerId: PlayerId; turnNumber: number };
export type CoreEvent =
	| { type: 'game-started'; playerCount: number }
	| (PlayerEvent & { type: 'keep-tickets'; count: number; ticketIds: TicketId[] })
	| (PlayerEvent & { type: 'draw-destination-tickets'; count: number })
	| (PlayerEvent & { type: 'draw-face-up'; card: TrainCard })
	| (PlayerEvent & { type: 'draw-train-deck' })
	| (PlayerEvent & {
			type: 'claim-route';
			routeId: RouteId;
			paymentColor: TrainColor;
			cars: number;
			locomotives: number;
			points: number;
	  })
	// Three face-up locomotives sent the whole market to the discards.
	| { type: 'market-reset'; turnNumber: number; discarded: TrainCard[] }
	| (PlayerEvent & { type: 'final-round' })
	| (PlayerEvent & { type: 'pass' })
	| { type: 'game-over'; winnerIds: PlayerId[] }
	| { type: 'note'; text: string };
export type GameEvent = CoreEvent | MechanicEvent;

export type ClaimRouteCommand = {
	type: 'claim-route';
	playerId: PlayerId;
	routeId: RouteId;
	paymentColor: TrainColor;
	// Locomotives to spend; when absent the claim uses as few as the hand allows.
	locomotives?: number;
	options?: ClaimOptions;
};

export type CoreCommand =
	| { type: 'keep-opening-tickets'; playerId: PlayerId; ticketIds: TicketId[] }
	| { type: 'keep-tickets'; playerId: PlayerId; ticketIds: TicketId[] }
	| { type: 'draw-destination-tickets'; playerId: PlayerId }
	| { type: 'draw-face-up'; playerId: PlayerId; index: number }
	| { type: 'draw-train-deck'; playerId: PlayerId }
	| ClaimRouteCommand
	// The rules have no pass; it only exists so a table with nothing left to draw or claim cannot stall.
	| { type: 'pass'; playerId: PlayerId };
export type Command = CoreCommand | MechanicCommand;

/** A command as a client proposes it; whoever applies it binds the acting player (see `validateCommand`). */
export type ClientCommand = Command extends infer C ? (C extends Command ? Omit<C, 'playerId'> : never) : never;

export function commandFor(playerId: PlayerId, cmd: ClientCommand): Command {
	return { ...cmd, playerId } as Command;
}

export interface GameState {
	version: typeof SAVE_VERSION;
	mapId: MapId;
	seed: string;
	rng: RngState;
	stack: EffectFrame[];
	players: Player[];
	currentPlayerIndex: number;
	turnNumber: number;
	trainDeck: TrainCard[];
	trainDiscard: TrainCard[];
	faceUpTrainCards: TrainCard[];
	destinationDeck: TicketId[];
	// Players still choosing opening tickets; an entry is removed once that player keeps tickets.
	openingTicketOffers: Record<PlayerId, TicketId[]>;
	claimedRoutes: Record<RouteId, PlayerId>;
	mechanics: MechanicStates;
	events: GameEvent[];
	finalRound: FinalRound | null;
	finalResults: FinalPlayerResult[] | null;
	history: Command[];
}

export interface Save {
	version: typeof SAVE_VERSION;
	state: GameState;
}
