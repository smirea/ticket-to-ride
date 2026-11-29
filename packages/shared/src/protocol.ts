import type { AnimationCue, MapId, Patch, PlayerColor, PlayerId, PlayerView } from '@repo/game';
import type { StateMsg } from './sync';

export type RoomCode = string;
export type RoomPhase = 'lobby' | 'playing' | 'finished';
export type RoomPlayerStatus = 'active' | 'abandoned' | 'left';
export type RoomFinishedReason = 'game-over' | 'abandoned';
export type MaxPlayers = 2 | 3 | 4 | 5;

export interface RoomPlayerProfile {
	name: string;
	color: PlayerColor;
}

/** A seat at the table. `id` is the public player id; it grants nothing on its own. */
export interface RoomPlayer extends RoomPlayerProfile {
	id: PlayerId;
	ready: boolean;
	status: RoomPlayerStatus;
	joinedAt: string;
}

/** What players may know about the settings. The seed never leaves the server; `customSeed` says one was chosen. */
export interface PublicRoomSettings {
	mapId: MapId;
	maxPlayers: MaxPlayers;
	customSeed: boolean;
}

/**
 * Issued once, when a request without a session creates or joins a room. The token is the secret: the client sends
 * it as `Authorization: Bearer <sessionToken>` and the server keeps only its hash.
 */
export interface SessionCredentials {
	playerId: PlayerId;
	sessionToken: string;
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
	// Only servers started with debug seeds enabled accept one.
	debugSeed?: string;
}

export interface CreateRoomRequest extends RoomPlayerProfile {
	settings?: RoomSettingsInput;
}

export type JoinRoomRequest = RoomPlayerProfile;

export interface SetReadyRequest {
	ready: boolean;
}

export interface RemovePlayerRequest {
	playerId: PlayerId;
}

export type UpdateRoomSettingsRequest = RoomSettingsInput;

export interface SubmitGameActionRequest {
	// The revision the move was chosen against. Opening ticket picks are accepted against any revision.
	expectedRevision: number;
	// Chosen by the client; a retry with the same id and move is answered with the current room.
	actionId: string;
	// A `@repo/game` command. The server binds the authenticated player and drops unknown fields.
	action: unknown;
}

export type RoomResponse =
	| { ok: true; room: RoomSnapshot; credentials?: SessionCredentials; acceptedActionId?: string }
	| { ok: false; error: string };

export type RoomDepartureResponse = { ok: true; room: RoomSnapshot | null } | { ok: false; error: string };

export type CurrentRoomResponse = { ok: true; room: RoomSnapshot | null } | { ok: false; error: string };

/**
 * The events of `GET /api/rooms/:code/events`, each sent as an SSE `event: <t>` whose data is the JSON event. A
 * stream starts with a `snapshot`; every later change is a `patch` against the snapshot as patched so far. `cues`
 * animate the change and are already projected for the viewer.
 */
export type RoomStreamEvent =
	| { t: 'snapshot'; seq: number; room: RoomSnapshot; cues?: AnimationCue[] }
	| { t: 'patch'; seq: number; patch: Patch[]; cues?: AnimationCue[] }
	| { t: 'closed'; code: RoomCode; revision: number };

export function roomStreamEvent(msg: StateMsg<RoomSnapshot>, cues: readonly AnimationCue[] = []): RoomStreamEvent {
	const extra = cues.length ? { cues: [...cues] } : {};
	return msg.t === 'state'
		? { t: 'snapshot', seq: msg.seq, room: msg.state, ...extra }
		: { t: 'patch', seq: msg.seq, patch: msg.patch, ...extra };
}

/** The state message inside a stream event, for a `StateMirror<RoomSnapshot>`; null for `closed`. */
export function roomStateMsg(event: RoomStreamEvent): StateMsg<RoomSnapshot> | null {
	if (event.t === 'snapshot') return { t: 'state', seq: event.seq, state: event.room };
	if (event.t === 'patch') return { t: 'patch', seq: event.seq, patch: event.patch };
	return null;
}
