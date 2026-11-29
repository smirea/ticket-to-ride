import { viewFor, type GameState, type PlayerId } from '@repo/game';
import type {
	PublicRoomSettings,
	RoomCode,
	RoomFinishedReason,
	RoomPhase,
	RoomPlayer,
	RoomSnapshot,
} from '@repo/shared/protocol';

/** The authoritative room, as the server holds it. Only `projectRoomSnapshot` turns it into something a player sees. */
export interface InternalRoomState {
	version: 2;
	code: RoomCode;
	revision: number;
	phase: RoomPhase;
	hostId: PlayerId;
	players: RoomPlayer[];
	settings: PublicRoomSettings;
	seed: string;
	game: GameState | null;
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
	finishedReason: RoomFinishedReason | null;
}

export function projectRoomSnapshot(room: InternalRoomState, viewerId: PlayerId): RoomSnapshot {
	return {
		version: 2,
		code: room.code,
		revision: room.revision,
		phase: room.phase,
		hostId: room.hostId,
		viewerId,
		players: room.players.map(player => ({ ...player })),
		settings: { ...room.settings },
		game: room.game ? viewFor(room.game, viewerId) : null,
		createdAt: room.createdAt,
		updatedAt: room.updatedAt,
		finishedAt: room.finishedAt,
		finishedReason: room.finishedReason,
	};
}
