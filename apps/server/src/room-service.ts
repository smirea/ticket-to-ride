import { isDeepStrictEqual } from 'node:util';
import {
	DEFAULT_MAP_ID,
	createGame,
	findGameMap,
	gameEngine,
	phaseOf,
	validateCommand,
	type Command,
	type PlayerId,
} from '@repo/game';
import type {
	CreateRoomRequest,
	JoinRoomRequest,
	PublicRoomSettings,
	RemovePlayerRequest,
	RoomCode,
	RoomPlayer,
	RoomPlayerProfile,
	RoomSettingsInput,
	SessionCredentials,
	SetReadyRequest,
	SubmitGameActionRequest,
	UpdateRoomSettingsRequest,
} from '@repo/shared/protocol';
import { mintSession } from './auth';
import type { InternalRoomState } from './projection';
import type { NewSession, RoomStore } from './room-store';
import type { RoomStreams } from './room-streams';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_PATTERN = /^[A-Z2-9]{6}$/;

export interface RoomServiceOptions {
	enableDebugSeeds: boolean;
	now?: () => Date;
	createCode?: () => string;
	createSeed?: () => string;
}

export class RoomError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

/** The room as the caller now sees it, and the credentials minted for a caller that came without a session. */
export interface SeatResult {
	room: InternalRoomState;
	credentials?: SessionCredentials;
}

export class RoomService {
	private readonly enableDebugSeeds: boolean;
	private readonly now: () => Date;
	private readonly createCode: () => string;
	private readonly createSeed: () => string;

	constructor(
		readonly store: RoomStore,
		readonly streams: RoomStreams,
		options: RoomServiceOptions,
	) {
		this.enableDebugSeeds = options.enableDebugSeeds;
		this.now = options.now ?? (() => new Date());
		this.createCode = options.createCode ?? randomRoomCode;
		this.createSeed = options.createSeed ?? (() => crypto.randomUUID());
	}

	createRoom(existingPlayerId: PlayerId | null, request: CreateRoomRequest): SeatResult {
		if (existingPlayerId && this.store.getCurrentRoom(existingPlayerId)) {
			throw new RoomError('Leave your current room first.', 409);
		}
		const { settings, seed } = this.resolveSettings(request.settings ?? {}, null);
		const code = this.allocateCode();
		const timestamp = this.timestamp();
		const { playerId, session, credentials } = this.identify(existingPlayerId, timestamp);
		const room: InternalRoomState = {
			version: 2,
			code,
			revision: 1,
			phase: 'lobby',
			hostId: playerId,
			players: [seat(playerId, request, timestamp)],
			settings,
			seed,
			game: null,
			createdAt: timestamp,
			updatedAt: timestamp,
			finishedAt: null,
			finishedReason: null,
		};
		this.store.createRoom(room, { session });
		return { room, ...(credentials ? { credentials } : {}) };
	}

	joinRoom(existingPlayerId: PlayerId | null, code: string, request: JoinRoomRequest): SeatResult {
		const room = this.requireRoom(code);
		if (existingPlayerId) {
			const current = this.store.getCurrentRoom(existingPlayerId);
			if (current?.code === room.code) return { room: current };
			if (current) throw new RoomError('Leave your current room first.', 409);
		}
		if (room.phase !== 'lobby') throw new RoomError('This game has already started.', 409);
		const active = activePlayers(room);
		if (active.length >= room.settings.maxPlayers) throw new RoomError('This room is full.', 409);
		if (active.some(player => player.color === request.color)) {
			throw new RoomError('That player color is already in use.', 409);
		}
		const timestamp = this.timestamp();
		const { playerId, session, credentials } = this.identify(existingPlayerId, timestamp);
		room.players.push(seat(playerId, request, timestamp));
		this.persist(room, { session });
		return { room, ...(credentials ? { credentials } : {}) };
	}

	leaveRoom(playerId: PlayerId, code: string): InternalRoomState | null {
		const room = this.findRoom(code);
		// A retried leave whose first response was lost finds the player already gone.
		const player = room?.players.find(item => item.id === playerId);
		if (!room || !player || player.status !== 'active') return null;
		if (room.phase === 'playing') throw new RoomError('Abandon the active game explicitly.', 409);

		if (room.phase === 'lobby') {
			room.players = room.players.filter(item => item.id !== playerId);
			if (room.players.length === 0) {
				this.store.deleteRoom(room.code);
				this.streams.close(room.code, room.revision + 1);
				return null;
			}
			if (room.hostId === playerId) room.hostId = room.players[0]!.id;
		} else {
			player.status = 'left';
			player.ready = false;
		}
		this.streams.disconnect(room.code, playerId);
		this.persist(room);
		return room;
	}

	removePlayer(playerId: PlayerId, code: string, request: RemovePlayerRequest): InternalRoomState {
		const room = this.requireRoom(code);
		requireActivePlayer(room, playerId);
		if (room.hostId !== playerId) throw new RoomError('Only the room host can remove players.', 403);
		if (room.phase !== 'lobby') throw new RoomError('Players can only be removed before the game starts.', 409);
		if (request.playerId === playerId) throw new RoomError('Leave the room instead.', 400);
		if (!room.players.some(player => player.id === request.playerId)) return room;
		room.players = room.players.filter(player => player.id !== request.playerId);
		this.streams.disconnect(room.code, request.playerId);
		this.persist(room);
		return room;
	}

	abandonRoom(playerId: PlayerId, code: string): InternalRoomState {
		const room = this.requireRoom(code);
		const player = requireActivePlayer(room, playerId);
		if (room.phase !== 'playing') throw new RoomError('Only an active game can be abandoned.', 409);
		player.status = 'abandoned';
		player.ready = false;
		room.phase = 'finished';
		room.finishedAt = this.timestamp();
		room.finishedReason = 'abandoned';
		this.persist(room);
		return room;
	}

	setReady(playerId: PlayerId, code: string, request: SetReadyRequest): InternalRoomState {
		const room = this.requireRoom(code);
		const player = requireActivePlayer(room, playerId);
		if (room.phase !== 'lobby') throw new RoomError('Readiness only applies in the lobby.', 409);
		if (player.ready === request.ready) return room;
		player.ready = request.ready;
		this.persist(room);
		return room;
	}

	updateSettings(playerId: PlayerId, code: string, request: UpdateRoomSettingsRequest): InternalRoomState {
		const room = this.requireRoom(code);
		requireActivePlayer(room, playerId);
		if (room.hostId !== playerId) throw new RoomError('Only the room host can change settings.', 403);
		if (room.phase !== 'lobby') throw new RoomError('Settings cannot change after the game starts.', 409);
		const { settings, seed } = this.resolveSettings(request, room);
		if (settings.maxPlayers < activePlayers(room).length) {
			throw new RoomError('maxPlayers cannot be smaller than the current player count.', 400);
		}
		if (isDeepStrictEqual(settings, room.settings) && seed === room.seed) return room;
		room.settings = settings;
		room.seed = seed;
		for (const player of room.players) player.ready = false;
		this.persist(room);
		return room;
	}

	startRoom(playerId: PlayerId, code: string): InternalRoomState {
		const room = this.requireRoom(code);
		requireActivePlayer(room, playerId);
		if (room.hostId !== playerId) throw new RoomError('Only the room host can start the game.', 403);
		if (room.phase === 'playing') return room;
		if (room.phase !== 'lobby') throw new RoomError('This room has already finished.', 409);
		const players = activePlayers(room);
		if (players.length < 2) throw new RoomError('At least two players are required.', 409);
		if (players.some(player => !player.ready)) throw new RoomError('Every player must be ready.', 409);
		const map = findGameMap(room.settings.mapId)!;
		if (!map.players.includes(players.length)) {
			throw new RoomError(`${map.name} is played with ${map.players.join(', ')} players.`, 409);
		}
		room.game = createGame({
			mapId: map.id,
			seed: room.seed,
			players: players.map(player => ({ id: player.id, name: player.name, color: player.color, isBot: false })),
		});
		room.phase = 'playing';
		this.persist(room);
		return room;
	}

	submitGameAction(playerId: PlayerId, code: string, request: SubmitGameActionRequest): InternalRoomState {
		const room = this.requireRoom(code);
		requirePlayer(room, playerId);
		let cmd: Command;
		try {
			cmd = validateCommand(room.settings.mapId, playerId, request.action);
		} catch (error) {
			throw new RoomError(`action is invalid: ${(error as Error).message}`, 400);
		}
		const duplicate = this.store.getAcceptedAction(room.code, request.actionId);
		if (duplicate) {
			if (duplicate.playerId !== playerId || !isDeepStrictEqual(duplicate.action, cmd)) {
				throw new RoomError('actionId was already used for another move.', 409);
			}
			return room;
		}
		if (room.phase !== 'playing' || !room.game) throw new RoomError('The room is not in an active game.', 409);
		requireActivePlayer(room, playerId);
		// Opening picks only touch the picker's own offer, so one chosen against an older revision is still valid.
		if (cmd.type !== 'keep-opening-tickets' && request.expectedRevision !== room.revision) {
			throw new RoomError('The table changed. Choose your move again.', 409);
		}

		const result = gameEngine.step(room.game, cmd);
		if (!result.ok) throw new RoomError(result.error, 422);
		room.game = result.state;
		const acceptedAt = this.timestamp();
		if (phaseOf(result.state).type === 'game-over') {
			room.phase = 'finished';
			room.finishedAt = acceptedAt;
			room.finishedReason = 'game-over';
		}
		this.bump(room, acceptedAt);
		this.store.saveRoom(room, { action: { playerId, actionId: request.actionId, action: cmd, acceptedAt } });
		this.streams.publish(room, result.cues);
		return room;
	}

	getRoom(playerId: PlayerId, code: string): InternalRoomState {
		const room = this.requireRoom(code);
		requireActivePlayer(room, playerId);
		return room;
	}

	getCurrentRoom(playerId: PlayerId): InternalRoomState | null {
		return this.store.getCurrentRoom(playerId);
	}

	resolveSession(tokenHash: string): PlayerId | null {
		return this.store.resolveSession(tokenHash);
	}

	private identify(
		existingPlayerId: PlayerId | null,
		createdAt: string,
	): { playerId: PlayerId; session?: NewSession; credentials?: SessionCredentials } {
		if (existingPlayerId) return { playerId: existingPlayerId };
		const { playerId, sessionToken, tokenHash } = mintSession();
		return { playerId, session: { tokenHash, playerId, createdAt }, credentials: { playerId, sessionToken } };
	}

	private resolveSettings(
		input: RoomSettingsInput,
		room: InternalRoomState | null,
	): { settings: PublicRoomSettings; seed: string } {
		if (input.debugSeed !== undefined && !this.enableDebugSeeds) {
			throw new RoomError('Custom seeds are only available on a debug server.', 403);
		}
		const map = findGameMap(input.mapId ?? room?.settings.mapId ?? DEFAULT_MAP_ID);
		if (!map) throw new RoomError('mapId is not a map.', 400);
		const seats = Math.max(...map.players);
		// Without an explicit count, a switch to a smaller map shrinks the table to fit it.
		const maxPlayers = input.maxPlayers ?? Math.min(room?.settings.maxPlayers ?? 5, seats);
		if (maxPlayers > seats) throw new RoomError(`${map.name} seats at most ${seats} players.`, 400);
		const customSeed = input.debugSeed !== undefined || (room?.settings.customSeed ?? false);
		return {
			settings: { mapId: map.id, maxPlayers: maxPlayers as PublicRoomSettings['maxPlayers'], customSeed },
			seed: input.debugSeed ?? room?.seed ?? this.createSeed(),
		};
	}

	private allocateCode(): RoomCode {
		for (let attempt = 0; attempt < 20; attempt += 1) {
			const candidate = this.createCode().toUpperCase();
			if (!ROOM_CODE_PATTERN.test(candidate)) throw new Error('Room code generator returned an invalid code.');
			if (!this.store.getRoom(candidate)) return candidate;
		}
		throw new RoomError('Could not allocate a room code.', 503);
	}

	private findRoom(code: string): InternalRoomState | null {
		const normalized = code.toUpperCase();
		return ROOM_CODE_PATTERN.test(normalized) ? this.store.getRoom(normalized) : null;
	}

	private requireRoom(code: string): InternalRoomState {
		const room = this.findRoom(code);
		if (!room) throw new RoomError('Room not found.', 404);
		return room;
	}

	private persist(room: InternalRoomState, options: { session?: NewSession } = {}): void {
		this.bump(room);
		this.store.saveRoom(room, options);
		this.streams.publish(room);
	}

	private bump(room: InternalRoomState, timestamp = this.timestamp()): void {
		room.revision += 1;
		room.updatedAt = timestamp;
	}

	private timestamp(): string {
		return this.now().toISOString();
	}
}

function seat(playerId: PlayerId, profile: RoomPlayerProfile, joinedAt: string): RoomPlayer {
	return { id: playerId, name: profile.name.trim(), color: profile.color, ready: false, status: 'active', joinedAt };
}

function requirePlayer(room: InternalRoomState, playerId: PlayerId): RoomPlayer {
	const player = room.players.find(item => item.id === playerId);
	if (!player) throw new RoomError('You are not a member of this room.', 403);
	return player;
}

function requireActivePlayer(room: InternalRoomState, playerId: PlayerId): RoomPlayer {
	const player = requirePlayer(room, playerId);
	if (player.status !== 'active') throw new RoomError('You are no longer active in this room.', 409);
	return player;
}

function activePlayers(room: InternalRoomState): RoomPlayer[] {
	return room.players.filter(player => player.status === 'active');
}

function randomRoomCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	return Array.from(bytes, byte => ROOM_ALPHABET[byte % ROOM_ALPHABET.length]).join('');
}
