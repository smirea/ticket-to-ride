import type { GameNames } from '../events';
import type { PlayerId, TrainCard, TrainColor } from '../ids';
import type { GameMap, MapMechanic, Route } from '../maps/types';
import type { ClaimRouteCommand, Command, GameState, Player } from '../state';
import type { PlayerView } from '../view';

/*
 * Mechanics extend the core game through module augmentation, so each one lives in its own file:
 *
 *   declare module './types' {
 *     interface MechanicStateMap { stations: { cities: Record<CityId, PlayerId> } }
 *     interface MechanicViewMap { stations: { cities: Record<CityId, PlayerId> } }
 *     interface MechanicCommandMap { 'build-station': { cityId: string } }
 *     interface MechanicFrameMap { 'wait-tunnel': { playerId: PlayerId; extra: number } }
 *     interface MechanicEventMap { 'build-station': { cityId: string } }
 *     interface ClaimOptions { stockCompany?: string }
 *     interface MechanicRulesMap { stations: { costs: number[] } }
 *   }
 */
export interface MechanicStateMap {}
// What one viewer may see of a mechanic's state.
export interface MechanicViewMap {}
export interface MechanicCommandMap {}
// Stack frames a mechanic pushes; list its wait frames in `Mechanic.waitFrames`.
export interface MechanicFrameMap {}
export interface MechanicEventMap {}
export interface ClaimOptions {}
// Per-map settings of a mechanic, given in `MapRules.mechanics`.
export interface MechanicRulesMap {}

export type MechanicCommandType = keyof MechanicCommandMap & string;
export type MechanicCommand = {
	[K in MechanicCommandType]: { type: K; playerId: PlayerId } & MechanicCommandMap[K];
}[MechanicCommandType];
export type MechanicFrameType = keyof MechanicFrameMap & string;
export type MechanicFrame = { [K in MechanicFrameType]: { t: K } & MechanicFrameMap[K] }[MechanicFrameType];
export type MechanicEvent = {
	[K in keyof MechanicEventMap & string]: { type: K; playerId: PlayerId; turnNumber: number } & MechanicEventMap[K];
}[keyof MechanicEventMap & string];
export type MechanicStates = Partial<MechanicStateMap>;
export type MechanicViews = Partial<MechanicViewMap>;

/**
 * When a command is legal:
 * - `turn`: as the whole turn, from `wait-turn`; the command ends the turn itself (emit `end-turn`).
 * - `draw`: wherever a train card draw is legal (first or second draw); finish with `finishDraw`.
 * - `frame`: while one of `frames` is on top of the stack.
 */
export type CommandTiming = 'turn' | 'draw' | 'frame';

export interface MechanicCommandDef<T extends MechanicCommandType = MechanicCommandType> {
	timing: CommandTiming;
	frames?: readonly MechanicFrameType[];
	// Strictly parses an untrusted payload (everything but `type` and `playerId`), keeping only known fields.
	parse(raw: Record<string, unknown>): MechanicCommandMap[T] | string;
	// Rule checks after the engine checked the frame and the actor; null when legal.
	check(state: GameState, cmd: Extract<MechanicCommand, { type: T }>): string | null;
	// Mutates an immer draft of a state `check` accepted.
	apply(draft: GameState, cmd: Extract<MechanicCommand, { type: T }>): void;
}

export function defineCommand<T extends MechanicCommandType>(def: MechanicCommandDef<T>): MechanicCommandDef {
	return def as unknown as MechanicCommandDef;
}

export interface ClaimPayment {
	color: TrainColor;
	cars: number;
	locomotives: number;
}

export interface ScoreLine {
	id: string;
	label: string;
	points: number;
	// Lines sharing a group are shown as one total in the standings, with each line as detail.
	group?: string;
}

export interface Mechanic {
	id: MapMechanic;
	// Checks a map's data when its mechanics are first resolved; a returned problem fails the import.
	validate?(map: GameMap): string | undefined;
	// Mutates a freshly dealt game draft: initial mechanic state, extra decks, hands.
	setup?(draft: GameState): void;
	commands?: Readonly<Record<string, MechanicCommandDef>>;
	waitFrames?: readonly MechanicFrameType[];
	// Event types this mechanic records, so saves can be checked.
	eventTypes?: readonly string[];
	// Picks this mechanic's fields from untrusted `claim-route.options`.
	parseClaimOptions?(raw: Record<string, unknown>): Partial<ClaimOptions> | string;
	validateClaim?(state: GameState, player: Player, route: Route, claim: ClaimRouteCommand): string | undefined;
	// Take over a validated claim instead of completing it now, e.g. to reveal tunnel cards first. The draft's
	// `wait-turn` is already popped; a mechanic that returns true emits the frames that finish the turn.
	interceptClaim?(draft: GameState, claim: ClaimRouteCommand, payment: ClaimPayment): boolean;
	// Side effects on the draft after the route is claimed and scored, before the turn ends.
	onClaim?(draft: GameState, player: Player, route: Route, claim: ClaimRouteCommand, payment: ClaimPayment): void;
	// Points for claiming a route when they differ from the length table.
	routePoints?(state: GameState, route: Route): number | undefined;
	// Adjusts the points of one claim from its options, e.g. doubling them.
	claimPoints?(state: GameState, route: Route, options: ClaimOptions, points: number): number;
	// Train pieces a claim takes from the player when they differ from the route length.
	claimTrains?(state: GameState, route: Route): number | undefined;
	// Routes a player may use for tickets besides their own, e.g. shared track or borrowed routes.
	ticketRoutes?(state: GameState, playerId: PlayerId): readonly Route[];
	hasTurnAction?(state: GameState, player: Player): boolean;
	// A supply a draw can take from, which keeps a second draw open when train cards run out.
	canDraw?(state: GameState): boolean;
	// Extra final-round trigger, checked at the end of each turn.
	triggersFinalRound?(state: GameState, player: Player): boolean;
	// Holds back the core train-count trigger while true, for maps whose end needs a second condition.
	holdsFinalRound?(state: GameState): boolean;
	// End-of-game score lines per player. May draw from `draft.rng`, e.g. to reveal hidden shares.
	scoring?(draft: GameState): Record<PlayerId, ScoreLine[]>;
	// Tie breaker after completed tickets and before the longest path bonus; higher wins.
	tiebreak?(state: GameState, playerId: PlayerId): number;
	// Candidate commands of this mechanic for `optionsFor`; illegal ones are filtered out through `reject`.
	commandChoices?(state: GameState, player: Player): Command[];
	// Alternative `claim-route.options` a claim of this route could carry, besides none.
	claimOptionChoices?(state: GameState, player: Player, route: Route, claim: ClaimRouteCommand): ClaimOptions[];
	// Lets a bot hold back from a legal claim it would play badly, e.g. a tunnel without spare cards.
	botDeclinesClaim?(state: GameState, player: Player, route: Route, payment: ClaimPayment): boolean;
	// Bots try mechanics before the core strategy; must answer every one of this mechanic's wait frames.
	chooseBotCommand?(state: GameState, player: Player): Command | undefined;
	// Options a bot adds to a route claim the core strategy chose.
	botClaimOptions?(state: GameState, player: Player, route: Route, claim: ClaimRouteCommand): ClaimOptions | undefined;
	// Routes a bot builds toward once its tickets are done or out of reach, e.g. for an end-game bonus.
	botGoalRoutes?(state: GameState, player: Player): readonly Route[];
	// What `viewerId` may see of this mechanic's state, stored at `PlayerView.mechanics[id]`.
	projectView?(state: GameState, viewerId: PlayerId): MechanicViews[keyof MechanicViews];
	// This mechanic's state as rule checks about the viewer's own moves read it, rebuilt from the viewer's view.
	// Required with `projectView`, so the UI can ask `reject` about a move without the hidden state.
	stateFromView?(view: PlayerView): MechanicStates[keyof MechanicStates];
	// An event as `viewerId` may see it, with private fields removed; undefined keeps it whole.
	projectEvent?(event: MechanicEvent, viewerId: PlayerId, state: GameState): MechanicEvent | undefined;
	// Checks the stored shape of this mechanic's state in a save.
	validateState?(state: GameState, map: GameMap): string | undefined;
	// Checks the stored shape of one of this mechanic's frames in a save.
	validateFrame?(frame: Record<string, unknown>, state: GameState): string | undefined;
	// Conservation and bounds problems in this mechanic's state.
	checkInvariants?(state: GameState): string[];
	// Train cards this mechanic holds outside the deck, discards, market and hands, e.g. a tunnel reveal.
	heldTrainCards?(state: GameState): readonly TrainCard[];
	// What the player did, e.g. 'drew a terrain card'; the journal adds the player's name.
	describeEvent?(event: MechanicEvent, state: GameNames): string | undefined;
}
