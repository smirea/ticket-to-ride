import type { AnimationCue, MapId, PlayerColor, PlayerId, PlayerView } from '@repo/game';
import type { RoomCommand } from './room';

export type RoomCode = string;
export type RoomPhase = 'lobby' | 'playing' | 'finished';
export type RoomPlayerStatus = 'active' | 'abandoned' | 'left';
export type RoomFinishedReason = 'game-over' | 'abandoned';
export type MaxPlayers = 2 | 3 | 4 | 5;

export interface RoomPlayerProfile {
	name: string;
	color: PlayerColor;
}

/** A seat at the table. `id` is the id the player's browser keeps, which is also its id on the network. */
export interface RoomPlayer extends RoomPlayerProfile {
	id: PlayerId;
	ready: boolean;
	status: RoomPlayerStatus;
	joinedAt: string;
}

/** What the table shows of the settings. The seed is not among them; `customSeed` says one was chosen. */
export interface PublicRoomSettings {
	mapId: MapId;
	maxPlayers: MaxPlayers;
	customSeed: boolean;
}

/** A room as one viewer sees it; the game inside is that viewer's `PlayerView`. */
export interface RoomSnapshot {
	version: 2;
	code: RoomCode;
	revision: number;
	phase: RoomPhase;
	hostId: PlayerId;
	viewerId: PlayerId;
	players: RoomPlayer[];
	settings: PublicRoomSettings;
	game: PlayerView | null;
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
	finishedReason: RoomFinishedReason | null;
}

export interface RoomSettingsInput {
	mapId?: MapId;
	maxPlayers?: MaxPlayers;
	// Only a table whose host runs with debug seeds on accepts one.
	debugSeed?: string;
}

export interface CreateRoomRequest extends RoomPlayerProfile {
	settings?: RoomSettingsInput;
}

export type JoinRoomRequest = RoomPlayerProfile;

export interface SubmitGameActionRequest {
	// The revision the move was chosen against. Opening ticket picks are accepted against any revision.
	expectedRevision: number;
	// Chosen by the client; a retry with the same id and move is answered without applying it again.
	actionId: string;
	// A `@repo/game` command. The host binds the sender and drops unknown fields.
	action: unknown;
}

/**
 * What crosses the table besides the room itself, which every browser mirrors from the one that hosts it. A player
 * sends the host a `request` and is answered with a `result`, after the room that request left. `cues` animate a
 * move: the host sends them just ahead of the room at `revision`, and each browser keeps the ones its player may see.
 */
export type RoomMsg =
	| { t: 'request'; id: string; command: RoomCommand }
	| { t: 'result'; id: string; ok: true }
	| { t: 'result'; id: string; ok: false; error: string; status: number }
	| { t: 'cues'; revision: number; cues: AnimationCue[] };
