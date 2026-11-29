import {
	DEFAULT_MAP_ID,
	createGame,
	findGameMap,
	gameEngine,
	phaseOf,
	validateCommand,
	viewFor,
	type AnimationCue,
	type Command,
	type GameState,
	type MapId,
	type PlayerColor,
	type PlayerId,
} from '@repo/game';
import type {
	CreateRoomRequest,
	PublicRoomSettings,
	RoomCode,
	RoomFinishedReason,
	RoomPhase,
	RoomPlayer,
	RoomPlayerProfile,
	RoomSettingsInput,
	RoomSnapshot,
} from './protocol';

/** How many accepted moves a room remembers, so a move sent twice is applied once. */
const ACCEPTED_KEPT = 32;

export interface AcceptedAction {
	actionId: string;
	playerId: PlayerId;
	action: Command;
}

/**
 * The whole room, as the browser that hosts it holds it and every browser at the table mirrors it. Players are
 * trusted: hands and the seed are in here, and each browser shows its own player only `projectRoomSnapshot`.
 */
export interface Room {
	version: 3;
	code: RoomCode;
	revision: number;
	phase: RoomPhase;
	hostId: PlayerId;
	players: RoomPlayer[];
	settings: PublicRoomSettings;
	seed: string;
	gameId: string | null;
	game: GameState | null;
	accepted: AcceptedAction[];
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
	finishedReason: RoomFinishedReason | null;
}

export interface GameHistoryPlayer {
	id: PlayerId;
	name: string;
	color: PlayerColor;
	score: number;
	rank: number;
	routePoints: number;
	ticketPoints: number;
	completedTickets: number;
	longestPath: number;
	longestRouteBonus: number;
}

export interface GameHistoryEntry {
	roomCode: RoomCode;
	mapId: MapId;
	endedAt: string;
	turns: number;
	winnerIds: PlayerId[];
	players: GameHistoryPlayer[];
}

/** What a player asks of the room. The browser that hosts it applies each with `applyRoomCommand`. */
export type RoomCommand =
	| { type: 'join'; profile: RoomPlayerProfile }
	| { type: 'leave' }
	| { type: 'abandon' }
	| { type: 'ready'; ready: boolean }
	| { type: 'settings'; settings: RoomSettingsInput }
	| { type: 'remove'; playerId: PlayerId }
	| { type: 'start' }
	// `expectedRevision` is the revision the move was chosen against, and `actionId` makes a retry harmless.
	| { type: 'action'; expectedRevision: number; actionId: string; action: unknown };

/** A refusal. `status` keeps the meaning the HTTP statuses had: 4xx is final, anything else may be retried. */
export class RoomError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

export interface RoomEnv {
	now: () => Date;
	createSeed: () => string;
	createGameId?: () => string;
	// Custom seeds are a debugging aid: a table only takes one when its host runs with them on.
	enableDebugSeeds: boolean;
}

export interface RoomChange {
	room: Room;
	// The cues that animate a move, unprojected: each browser keeps the ones its player may see.
	cues: readonly AnimationCue[];
}

export function createRoom(code: RoomCode, hostId: PlayerId, request: CreateRoomRequest, env: RoomEnv): Room {
	const { settings, seed } = resolveSettings(request.settings ?? {}, null, env);
	const timestamp = env.now().toISOString();
	return {
		version: 3,
		code,
		revision: 1,
		phase: 'lobby',
		hostId,
		players: [seat(hostId, request, timestamp)],
		settings,
		seed,
		gameId: null,
		game: null,
		accepted: [],
		createdAt: timestamp,
		updatedAt: timestamp,
		finishedAt: null,
		finishedReason: null,
	};
}

/**
 * The room after `playerId`'s command, or a `RoomError` saying why it is refused. A command that changes nothing
 * answers with the same room. `room` is never changed: what a command leaves alone is shared with the result.
 */
export function applyRoomCommand(room: Room, playerId: PlayerId, command: RoomCommand, env: RoomEnv): RoomChange {
	const timestamp = env.now().toISOString();
	const changed = (next: Partial<Room>, cues: readonly AnimationCue[] = []): RoomChange => ({
		room: { ...room, ...next, revision: room.revision + 1, updatedAt: timestamp },
		cues,
	});
	const same: RoomChange = { room, cues: [] };
	const update = (id: PlayerId, change: Partial<RoomPlayer>) =>
		room.players.map(player => (player.id === id ? { ...player, ...change } : player));

	switch (command.type) {
		case 'join': {
			const seated = room.players.find(player => player.id === playerId);
			if (seated?.status === 'active') return same;
			if (room.phase !== 'lobby') throw new RoomError('This game has already started.', 409);
			const active = activePlayers(room);
			if (active.length >= room.settings.maxPlayers) throw new RoomError('This room is full.', 409);
			if (active.some(player => player.color === command.profile.color)) {
				throw new RoomError('That player color is already in use.', 409);
			}
			return changed({ players: [...room.players, seat(playerId, command.profile, timestamp)] });
		}
		case 'leave': {
			// A retried leave whose first answer was lost finds the player already gone.
			const player = room.players.find(item => item.id === playerId);
			if (!player || player.status !== 'active') return same;
			if (room.phase === 'playing') throw new RoomError('Abandon the active game explicitly.', 409);
			if (room.phase === 'finished') return changed({ players: update(playerId, { status: 'left', ready: false }) });
			const players = room.players.filter(item => item.id !== playerId);
			return changed({ players, hostId: room.hostId === playerId ? (players[0]?.id ?? room.hostId) : room.hostId });
		}
		case 'remove': {
			requireActivePlayer(room, playerId);
			if (room.hostId !== playerId) throw new RoomError('Only the room host can remove players.', 403);
			if (room.phase !== 'lobby') throw new RoomError('Players can only be removed before the game starts.', 409);
			if (command.playerId === playerId) throw new RoomError('Leave the room instead.', 400);
			if (!room.players.some(player => player.id === command.playerId)) return same;
			return changed({ players: room.players.filter(player => player.id !== command.playerId) });
		}
		case 'abandon': {
			requireActivePlayer(room, playerId);
			if (room.phase !== 'playing') throw new RoomError('Only an active game can be abandoned.', 409);
			return changed({
				players: update(playerId, { status: 'abandoned', ready: false }),
				phase: 'finished',
				finishedAt: timestamp,
				finishedReason: 'abandoned',
			});
		}
		case 'ready': {
			const player = requireActivePlayer(room, playerId);
			if (room.phase !== 'lobby') throw new RoomError('Readiness only applies in the lobby.', 409);
			if (player.ready === command.ready) return same;
			return changed({ players: update(playerId, { ready: command.ready }) });
		}
		case 'settings': {
			requireActivePlayer(room, playerId);
			if (room.hostId !== playerId) throw new RoomError('Only the room host can change settings.', 403);
			if (room.phase !== 'lobby') throw new RoomError('Settings cannot change after the game starts.', 409);
			const { settings, seed } = resolveSettings(command.settings, room, env);
			if (settings.maxPlayers < activePlayers(room).length) {
				throw new RoomError('maxPlayers cannot be smaller than the current player count.', 400);
			}
			if (sameJson(settings, room.settings) && seed === room.seed) return same;
			return changed({ settings, seed, players: room.players.map(player => ({ ...player, ready: false })) });
		}
		case 'start': {
			requireActivePlayer(room, playerId);
			if (room.hostId !== playerId) throw new RoomError('Only the room host can start the game.', 403);
			if (room.phase === 'playing') return same;
			if (room.phase !== 'lobby') throw new RoomError('This room has already finished.', 409);
			const players = activePlayers(room);
			if (players.length < 2) throw new RoomError('At least two players are required.', 409);
			if (players.some(player => !player.ready)) throw new RoomError('Every player must be ready.', 409);
			const map = findGameMap(room.settings.mapId)!;
			if (!map.players.includes(players.length)) {
				throw new RoomError(`${map.name} is played with ${map.players.join(', ')} players.`, 409);
			}
			const game = createGame({
				mapId: map.id,
				seed: room.seed,
				players: players.map(player => ({ id: player.id, name: player.name, color: player.color, isBot: false })),
			});
			const gameId = env.createGameId?.() ?? `${room.code}:${crypto.randomUUID()}`;
			return changed({ gameId, game, phase: 'playing' });
		}
		case 'action': {
			requirePlayer(room, playerId);
			let cmd: Command;
			try {
				cmd = validateCommand(room.settings.mapId, playerId, command.action);
			} catch (error) {
				throw new RoomError(`action is invalid: ${(error as Error).message}`, 400);
			}
			const duplicate = room.accepted.find(item => item.actionId === command.actionId);
			if (duplicate) {
				if (duplicate.playerId !== playerId || !sameJson(duplicate.action, cmd)) {
					throw new RoomError('actionId was already used for another move.', 409);
				}
				return same;
			}
			if (room.phase !== 'playing' || !room.game) throw new RoomError('The room is not in an active game.', 409);
			requireActivePlayer(room, playerId);
			// Opening picks only touch the picker's own offer, so one chosen against an older revision is still valid.
			if (cmd.type !== 'keep-opening-tickets' && command.expectedRevision !== room.revision) {
				throw new RoomError('The table changed. Choose your move again.', 409);
			}
			const result = gameEngine.step(room.game, cmd);
			if (!result.ok) throw new RoomError(result.error, 422);
			const over = phaseOf(result.state).type === 'game-over';
			return changed(
				{
					game: result.state,
					accepted: [...room.accepted, { actionId: command.actionId, playerId, action: cmd }].slice(-ACCEPTED_KEPT),
					...(over ? { phase: 'finished' as const, finishedAt: timestamp, finishedReason: 'game-over' as const } : {}),
				},
				result.cues,
			);
		}
	}
}

/** The room as one player may see it: the game inside is that player's `PlayerView`, and the seed is left out. */
export function projectRoomSnapshot(room: Room, viewerId: PlayerId): RoomSnapshot {
	return {
		version: 2,
		code: room.code,
		revision: room.revision,
		phase: room.phase,
		hostId: room.hostId,
		viewerId,
		players: room.players,
		settings: room.settings,
		game: room.game ? viewFor(room.game, viewerId) : null,
		createdAt: room.createdAt,
		updatedAt: room.updatedAt,
		finishedAt: room.finishedAt,
		finishedReason: room.finishedReason,
	};
}

const ROOM_CODE = /^[A-Z]{4}$/;

/** The shared game id and history entry of a completed game, or null while in progress or abandoned. */
export function completedGame(room: Room): { id: string; entry: GameHistoryEntry } | null {
	if (
		room.phase !== 'finished' ||
		room.finishedReason !== 'game-over' ||
		!room.gameId ||
		!room.finishedAt ||
		!room.game?.finalResults
	) {
		return null;
	}
	const phase = phaseOf(room.game);
	if (phase.type !== 'game-over') return null;

	const playersById = new Map(room.game.players.map(player => [player.id, player]));
	return {
		id: room.gameId,
		entry: {
			roomCode: room.code,
			mapId: room.settings.mapId,
			endedAt: room.finishedAt,
			turns: room.game.turnNumber,
			winnerIds: [...phase.winnerIds],
			players: room.game.finalResults.map(result => {
				const player = playersById.get(result.playerId);
				return {
					id: result.playerId,
					name: player?.name ?? result.playerId,
					color: player?.color ?? 'red',
					score: result.finalScore,
					rank: result.rank,
					routePoints: result.routePoints,
					ticketPoints: result.ticketPoints,
					completedTickets: result.completedTickets,
					longestPath: result.longestPath,
					longestRouteBonus: result.longestRouteBonus,
				};
			}),
		},
	};
}

function isHistoryPlayer(value: unknown): value is GameHistoryPlayer {
	const player = value as Partial<GameHistoryPlayer> | null;
	return (
		typeof player === 'object' &&
		player !== null &&
		typeof player.id === 'string' &&
		typeof player.name === 'string' &&
		typeof player.color === 'string' &&
		typeof player.score === 'number' &&
		typeof player.rank === 'number'
	);
}

export function parseGameHistoryEntry(raw: unknown, id: string): GameHistoryEntry {
	const entry = raw as Partial<GameHistoryEntry> | null;
	if (
		typeof entry !== 'object' ||
		entry === null ||
		typeof entry.roomCode !== 'string' ||
		!ROOM_CODE.test(entry.roomCode) ||
		!id.startsWith(`${entry.roomCode}:`) ||
		typeof entry.mapId !== 'string' ||
		!findGameMap(entry.mapId) ||
		typeof entry.endedAt !== 'string' ||
		Number.isNaN(Date.parse(entry.endedAt)) ||
		typeof entry.turns !== 'number' ||
		!Array.isArray(entry.winnerIds) ||
		!Array.isArray(entry.players) ||
		!entry.players.every(isHistoryPlayer)
	) {
		throw new Error('Invalid game');
	}
	return entry as GameHistoryEntry;
}

function resolveSettings(
	input: RoomSettingsInput,
	room: Room | null,
	env: RoomEnv,
): { settings: PublicRoomSettings; seed: string } {
	if (input.debugSeed !== undefined && !env.enableDebugSeeds) {
		throw new RoomError('Custom seeds are only available at a debug table.', 403);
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
		seed: input.debugSeed ?? room?.seed ?? env.createSeed(),
	};
}

function seat(playerId: PlayerId, profile: RoomPlayerProfile, joinedAt: string): RoomPlayer {
	return { id: playerId, name: profile.name.trim(), color: profile.color, ready: false, status: 'active', joinedAt };
}

function requirePlayer(room: Room, playerId: PlayerId): RoomPlayer {
	const player = room.players.find(item => item.id === playerId);
	if (!player) throw new RoomError('You are not a member of this room.', 403);
	return player;
}

function requireActivePlayer(room: Room, playerId: PlayerId): RoomPlayer {
	const player = requirePlayer(room, playerId);
	if (player.status !== 'active') throw new RoomError('You are no longer active in this room.', 409);
	return player;
}

function activePlayers(room: Room): RoomPlayer[] {
	return room.players.filter(player => player.status === 'active');
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
