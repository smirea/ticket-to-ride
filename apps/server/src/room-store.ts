import { PLAYER_COLORS, findGameMap, parseSave, toSave, type Command, type PlayerId } from '@repo/game';
import type { RoomCode } from '@repo/shared/protocol';
import { Database } from 'bun:sqlite';
import type { InternalRoomState } from './projection';

export interface AcceptedGameAction {
	id: number;
	roomCode: RoomCode;
	actionId: string;
	playerId: PlayerId;
	action: Command;
	resultingRevision: number;
	acceptedAt: string;
}

export interface NewSession {
	tokenHash: string;
	playerId: PlayerId;
	createdAt: string;
}

export interface SaveRoomOptions {
	// A session minted by this request; stored in the same transaction as the room it created or joined.
	session?: NewSession;
	action?: { playerId: PlayerId; actionId: string; action: Command; acceptedAt: string };
}

interface ActionRow {
	id: number;
	room_code: string;
	action_id: string;
	player_id: string;
	action_json: string;
	resulting_revision: number;
	accepted_at: string;
}

export class RoomStore {
	readonly database: Database;

	constructor(filename: string) {
		this.database = new Database(filename, { create: true, strict: true });
		this.database.exec('PRAGMA foreign_keys = ON');
		this.database.exec('PRAGMA journal_mode = WAL');
		this.database.exec('PRAGMA synchronous = NORMAL');
		this.database.exec(`
			CREATE TABLE IF NOT EXISTS sessions (
				token_hash TEXT PRIMARY KEY,
				player_id TEXT NOT NULL UNIQUE,
				created_at TEXT NOT NULL
			);

			CREATE TABLE IF NOT EXISTS rooms (
				code TEXT PRIMARY KEY,
				phase TEXT NOT NULL,
				revision INTEGER NOT NULL,
				state_json TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			);

			CREATE TABLE IF NOT EXISTS room_members (
				room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
				player_id TEXT NOT NULL,
				current INTEGER NOT NULL,
				PRIMARY KEY (room_code, player_id)
			);

			CREATE INDEX IF NOT EXISTS room_members_current ON room_members(player_id, current);

			CREATE TABLE IF NOT EXISTS accepted_game_actions (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
				action_id TEXT NOT NULL,
				player_id TEXT NOT NULL,
				action_json TEXT NOT NULL,
				resulting_revision INTEGER NOT NULL,
				accepted_at TEXT NOT NULL,
				UNIQUE (room_code, action_id)
			);
		`);
	}

	close(): void {
		this.database.close();
	}

	createSession(tokenHash: string, playerId: PlayerId, createdAt: string): void {
		this.database
			.query('INSERT INTO sessions (token_hash, player_id, created_at) VALUES (?, ?, ?)')
			.run(tokenHash, playerId, createdAt);
	}

	resolveSession(tokenHash: string): PlayerId | null {
		const row = this.database
			.query<{ player_id: string }, [string]>('SELECT player_id FROM sessions WHERE token_hash = ?')
			.get(tokenHash);
		return row?.player_id ?? null;
	}

	getRoom(code: RoomCode): InternalRoomState | null {
		const row = this.database
			.query<{ state_json: string }, [string]>('SELECT state_json FROM rooms WHERE code = ?')
			.get(code);
		return row ? restoreRoom(code, row.state_json) : null;
	}

	getCurrentRoom(playerId: PlayerId): InternalRoomState | null {
		const row = this.database
			.query<{ code: string; state_json: string }, [string]>(
				`SELECT rooms.code, rooms.state_json
				 FROM room_members
				 JOIN rooms ON rooms.code = room_members.room_code
				 WHERE room_members.player_id = ? AND room_members.current = 1
				 ORDER BY rooms.updated_at DESC
				 LIMIT 1`,
			)
			.get(playerId);
		return row ? restoreRoom(row.code, row.state_json) : null;
	}

	createRoom(room: InternalRoomState, options: SaveRoomOptions = {}): void {
		this.database.transaction(() => {
			this.insertSession(options.session);
			this.database
				.query(
					`INSERT INTO rooms (code, phase, revision, state_json, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run(room.code, room.phase, room.revision, serializeRoom(room), room.createdAt, room.updatedAt);
			this.replaceMembers(room);
		})();
	}

	saveRoom(room: InternalRoomState, options: SaveRoomOptions = {}): void {
		this.database.transaction(() => {
			this.insertSession(options.session);
			this.database
				.query('UPDATE rooms SET phase = ?, revision = ?, state_json = ?, updated_at = ? WHERE code = ?')
				.run(room.phase, room.revision, serializeRoom(room), room.updatedAt, room.code);
			this.replaceMembers(room);
			const accepted = options.action;
			if (accepted) {
				this.database
					.query(
						`INSERT INTO accepted_game_actions
						 (room_code, action_id, player_id, action_json, resulting_revision, accepted_at)
						 VALUES (?, ?, ?, ?, ?, ?)`,
					)
					.run(
						room.code,
						accepted.actionId,
						accepted.playerId,
						JSON.stringify(accepted.action),
						room.revision,
						accepted.acceptedAt,
					);
			}
		})();
	}

	deleteRoom(code: RoomCode): void {
		this.database.query('DELETE FROM rooms WHERE code = ?').run(code);
	}

	getAcceptedAction(roomCode: RoomCode, actionId: string): AcceptedGameAction | null {
		const row = this.database
			.query<ActionRow, [string, string]>('SELECT * FROM accepted_game_actions WHERE room_code = ? AND action_id = ?')
			.get(roomCode, actionId);
		return row ? rowToAcceptedAction(row) : null;
	}

	listAcceptedActions(roomCode: RoomCode): AcceptedGameAction[] {
		return this.database
			.query<ActionRow, [string]>('SELECT * FROM accepted_game_actions WHERE room_code = ? ORDER BY id')
			.all(roomCode)
			.map(rowToAcceptedAction);
	}

	private insertSession(session: NewSession | undefined): void {
		if (session) this.createSession(session.tokenHash, session.playerId, session.createdAt);
	}

	private replaceMembers(room: InternalRoomState): void {
		this.database.query('DELETE FROM room_members WHERE room_code = ?').run(room.code);
		const insert = this.database.query('INSERT INTO room_members (room_code, player_id, current) VALUES (?, ?, ?)');
		for (const player of room.players) {
			insert.run(room.code, player.id, player.status === 'active' && room.phase !== 'finished' ? 1 : 0);
		}
	}
}

function rowToAcceptedAction(row: ActionRow): AcceptedGameAction {
	return {
		id: row.id,
		roomCode: row.room_code,
		actionId: row.action_id,
		playerId: row.player_id,
		action: JSON.parse(row.action_json) as Command,
		resultingRevision: row.resulting_revision,
		acceptedAt: row.accepted_at,
	};
}

function serializeRoom(room: InternalRoomState): string {
	return JSON.stringify({ ...room, game: room.game ? toSave(room.game) : null });
}

const ROOM_KEYS = [
	'version',
	'code',
	'revision',
	'phase',
	'hostId',
	'players',
	'settings',
	'seed',
	'game',
	'createdAt',
	'updatedAt',
	'finishedAt',
	'finishedReason',
];
const PLAYER_KEYS = ['id', 'name', 'color', 'ready', 'status', 'joinedAt'];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const own = Object.keys(value);
	return own.length === keys.length && keys.every(key => key in value);
}

function isText(value: unknown, max = 256): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= max;
}

/**
 * A stored room, checked as strictly as the game inside it: a row that does not hold a whole, consistent room throws
 * instead of reaching a player.
 */
function restoreRoom(code: RoomCode, serialized: string): InternalRoomState {
	const fail = (problem: string): never => {
		throw new Error(`Stored room ${code} is corrupt: ${problem}.`);
	};
	let raw: unknown;
	try {
		raw = JSON.parse(serialized);
	} catch {
		fail('not JSON');
	}
	if (!isRecord(raw) || !hasExactKeys(raw, ROOM_KEYS)) return fail('unexpected fields');
	if (raw.version !== 2) fail(`version ${String(raw.version)}`);
	if (raw.code !== code) fail('code does not match its row');
	if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) < 1) fail('bad revision');
	if (raw.phase !== 'lobby' && raw.phase !== 'playing' && raw.phase !== 'finished') fail('bad phase');
	if (!isText(raw.seed, 256)) fail('missing seed');
	for (const key of ['createdAt', 'updatedAt']) if (!isText(raw[key])) fail(`bad ${key}`);
	if (raw.finishedAt !== null && !isText(raw.finishedAt)) fail('bad finishedAt');
	if (raw.finishedReason !== null && raw.finishedReason !== 'game-over' && raw.finishedReason !== 'abandoned') {
		fail('bad finishedReason');
	}
	const settings = raw.settings;
	if (!isRecord(settings) || !hasExactKeys(settings, ['mapId', 'maxPlayers', 'customSeed'])) fail('bad settings');
	const { mapId, maxPlayers, customSeed } = settings as Record<string, unknown>;
	if (typeof mapId !== 'string' || !findGameMap(mapId)) fail('unknown map');
	if (![2, 3, 4, 5].includes(maxPlayers as number)) fail('bad maxPlayers');
	if (typeof customSeed !== 'boolean') fail('bad customSeed');
	if (!Array.isArray(raw.players)) return fail('bad players');
	for (const player of raw.players) {
		if (!isRecord(player) || !hasExactKeys(player, PLAYER_KEYS)) fail('bad player');
		const { id, name, color, ready, status, joinedAt } = player as Record<string, unknown>;
		if (!isText(id, 64) || !isText(name, 32) || !isText(joinedAt) || typeof ready !== 'boolean') fail('bad player');
		if (!(PLAYER_COLORS as readonly unknown[]).includes(color)) fail('bad player color');
		if (status !== 'active' && status !== 'abandoned' && status !== 'left') fail('bad player status');
	}
	if (!raw.players.some(player => player.id === raw.hostId) && raw.players.length > 0) fail('host is not seated');
	let game = null;
	if (raw.game !== null) {
		try {
			game = parseSave(raw.game).state;
		} catch (error) {
			fail(`game: ${(error as Error).message}`);
		}
		if (game!.mapId !== mapId) fail('game map does not match settings');
	} else if (raw.phase === 'playing') fail('a playing room has no game');
	return { ...(raw as unknown as InternalRoomState), game };
}
