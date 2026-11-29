import { PLAYER_COLORS, type AnimationCue, type PlayerId } from '@repo/game';
import type {
	CreateRoomRequest,
	JoinRoomRequest,
	RoomPlayerProfile,
	RoomSettingsInput,
	RoomSnapshot,
	SubmitGameActionRequest,
} from '@repo/shared/protocol';
import {
	completedGame,
	createRoom as newRoom,
	projectRoomSnapshot,
	type GameHistoryEntry,
	type RoomCommand,
} from '@repo/shared/room';
import {
	createGameId,
	createGameReporter,
	createPeerId,
	createRoomCode,
	createWebRtcTransport,
	type GameReporter,
	type Transport,
} from '@stefan.inc/game-networking';
import { RoomApiError } from './errors';
import { RoomConnection, type RoomStatus } from './room-connection';
import { debugId, LS, preserveDebugId, type StoredSeat } from './storage';

export { RoomApiError } from './errors';
export { preserveDebugId } from './storage';

const REPORTS_KEY = 'reports';
const ROOM_CODE_LENGTH = 4;

export type RoomStreamStatus = RoomStatus | 'offline';

/** The id this browser plays as. It is made once and kept, so a reload sits back down as the same player. */
export function getStoredPlayerId(): PlayerId {
	const stored = LS.get('player');
	if (typeof stored === 'string' && stored) return stored;
	const id = createPeerId();
	LS.set({ player: id });
	return id;
}

function storedSeat(): StoredSeat | null {
	const value = LS.get('seat');
	if (typeof value !== 'object' || value === null || typeof value.code !== 'string') return null;
	return { code: value.code, state: value.state ?? null, version: Number(value.version) || 0 };
}

/** Whether this browser is seated at `code`, which is what lets it open that table's page. */
export function hasSeat(code: string): boolean {
	return storedSeat()?.code === normalizeRoomCode(code);
}

export function loadPlayerProfile(): RoomPlayerProfile | null {
	const value = LS.get('profile');
	if (typeof value !== 'object' || value === null || !('name' in value) || !('color' in value)) return null;
	const { name, color } = value;
	if (typeof name !== 'string' || !name.trim()) return null;
	if (!(PLAYER_COLORS as readonly unknown[]).includes(color)) return null;
	return { name: name.trim(), color };
}

export function savePlayerProfile(profile: RoomPlayerProfile): void {
	LS.set({ profile: { name: profile.name.trim(), color: profile.color } });
}

export function normalizeRoomCode(value: string): string {
	return value
		.toUpperCase()
		.replace(/[^A-Z]/g, '')
		.slice(0, ROOM_CODE_LENGTH);
}

export function roomPageUrl(code: string): string {
	return preserveDebugId(`/room/${normalizeRoomCode(code)}`);
}

let transport: Transport | undefined;
let gameReporter: GameReporter<GameHistoryEntry> | undefined;
let active: RoomConnection | null = null;

function reporter(): GameReporter<GameHistoryEntry> {
	gameReporter ??= createGameReporter<GameHistoryEntry>({
		url: '/api/games',
		storage: LS.storage(),
		storageKey: REPORTS_KEY,
	});
	return gameReporter;
}

// Flush any finished games left over from a previous session as soon as the app opens.
if (typeof window !== 'undefined') reporter();

function connect(code: string, options: { create: boolean; fresh?: boolean }): RoomConnection {
	// A connection that was refused stays the one for its table until the page asks for another (`reconnect`), so
	// that a tab its player replaced does not quietly sit back down and take the seat from the newer one.
	if (active?.code === code) return active;
	active?.close();
	transport ??= createWebRtcTransport({ signalUrl: new URL(__SIGNAL_URL__, location.href).href });
	const seat = storedSeat();
	const resume =
		!options.fresh && seat?.code === code && seat.state ? { state: seat.state, version: seat.version } : null;
	active = new RoomConnection({
		code,
		playerId: getStoredPlayerId(),
		name: loadPlayerProfile()?.name ?? 'Player',
		transport,
		create: options.create,
		...(resume ? { resume } : {}),
		env: {
			now: () => new Date(),
			createSeed: () => crypto.randomUUID(),
			createGameId: () => createGameId(code),
			// Custom seeds are a debugging aid, taken when the browser that hosts the table is a debug tab.
			enableDebugSeeds: debugId() !== null || new URLSearchParams(location.search).get('debug') === '1',
		},
		keep: kept => {
			// A browser that only looked at a table it could not join keeps nothing of it.
			if (storedSeat()?.code === code) LS.set({ seat: { code, ...kept } });
		},
		report: reporter().observe(completedGame),
	});
	return active;
}

function release(connection: RoomConnection) {
	connection.close();
	if (active === connection) active = null;
}

/** The connection to the table this browser is seated at. */
function seatAt(code: string): RoomConnection {
	const normalized = normalizeRoomCode(code);
	if (!hasSeat(normalized)) throw new RoomApiError('Join this room from the lobby first.', 401);
	return connect(normalized, { create: true });
}

async function ask(code: string, command: RoomCommand): Promise<RoomSnapshot> {
	const connection = seatAt(code);
	await connection.arrive();
	return connection.request(command);
}

/** The room this browser is seated in, as it last held it, or null when it has no seat. */
export async function getCurrentRoom(): Promise<RoomSnapshot | null> {
	const seat = storedSeat();
	if (!seat) return null;
	if (active?.code === seat.code) return active.snapshot();
	return seat.state ? projectRoomSnapshot(seat.state, getStoredPlayerId()) : null;
}

export async function getRoom(code: string): Promise<RoomSnapshot> {
	const connection = seatAt(code);
	await connection.arrive();
	return connection.snapshot()!;
}

export async function createRoom(body: CreateRoomRequest): Promise<RoomSnapshot> {
	if (storedSeat()) throw new RoomApiError('Leave your current room first.', 409);
	// Nothing reserves a code, so one that turns out to be someone's table is given up for another.
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const connection = connect(createRoomCode(ROOM_CODE_LENGTH), { create: true, fresh: true });
		if (!(await connection.founds())) {
			release(connection);
			continue;
		}
		// The seat is taken before the room exists, so that the room is kept from its first state on.
		LS.set({ seat: { code: connection.code, state: null, version: 0 } });
		try {
			return connection.open(env => newRoom(connection.code, connection.playerId, body, env));
		} catch (error) {
			LS.delete('seat');
			release(connection);
			throw error;
		}
	}
	throw new RoomApiError('Could not find a free room code. Try again.', 503);
}

export async function joinRoom(code: string, body: JoinRoomRequest): Promise<RoomSnapshot> {
	const normalized = normalizeRoomCode(code);
	const seat = storedSeat();
	if (seat && seat.code !== normalized) throw new RoomApiError('Leave your current room first.', 409);
	// Joining is asking again: a connection this table closed, as it does on a removed player, is not kept.
	if (active?.code === normalized && active.status === 'closed') release(active);
	const connection = connect(normalized, { create: Boolean(seat) });
	try {
		await connection.arrive();
		if (!seat) LS.set({ seat: { code: normalized, state: null, version: 0 } });
		return await connection.request({ type: 'join', profile: body });
	} catch (error) {
		if (!seat) {
			LS.delete('seat');
			release(connection);
		}
		throw error;
	}
}

export async function leaveRoom(code: string): Promise<RoomSnapshot | null> {
	const connection = seatAt(code);
	try {
		await connection.arrive();
		await connection.request({ type: 'leave' });
	} catch (error) {
		// A live game is abandoned, never left. Any other failure is a table nobody is at, which is left by forgetting it.
		if (error instanceof RoomApiError && error.status === 409) throw error;
	}
	LS.delete('seat');
	// The browser that hosts gives the room without it time to reach the others before it goes.
	if (connection.hosting) await new Promise(resolve => setTimeout(resolve, 300));
	release(connection);
	return null;
}

export function abandonRoom(code: string): Promise<RoomSnapshot> {
	return ask(code, { type: 'abandon' });
}

export function setRoomReady(code: string, ready: boolean): Promise<RoomSnapshot> {
	return ask(code, { type: 'ready', ready });
}

export function updateRoomSettings(code: string, settings: RoomSettingsInput): Promise<RoomSnapshot> {
	return ask(code, { type: 'settings', settings });
}

export function removeRoomPlayer(code: string, playerId: string): Promise<RoomSnapshot> {
	return ask(code, { type: 'remove', playerId });
}

export function startRoom(code: string): Promise<RoomSnapshot> {
	return ask(code, { type: 'start' });
}

export async function submitRoomAction(
	code: string,
	body: SubmitGameActionRequest,
): Promise<{ room: RoomSnapshot; acceptedActionId: string }> {
	return { room: await ask(code, { type: 'action', ...body }), acceptedActionId: body.actionId };
}

export interface RoomStreamHandlers {
	// The room after each change, with the cues that animate it, already projected for this viewer.
	onupdate: (room: RoomSnapshot, cues: readonly AnimationCue[]) => void;
	onstatus: (status: RoomStreamStatus) => void;
	// This player is not at the table: it never joined, was removed, or plays in another tab.
	onrefused: (error: RoomApiError) => void;
}

export interface RoomStream {
	reconnect(): void;
	close(): void;
}

/** Follows the table this browser is seated at, and leaves it connected for as long as the stream is open. */
export function openRoomStream(code: string, handlers: RoomStreamHandlers): RoomStream {
	let connection: RoomConnection;
	let unsubscribe = () => {};
	const open = () => {
		try {
			connection = seatAt(code);
		} catch (error) {
			handlers.onstatus('closed');
			handlers.onrefused(error as RoomApiError);
			return;
		}
		unsubscribe = connection.subscribe({
			update: handlers.onupdate,
			status: handlers.onstatus,
			refused: error => {
				if (error.status === 403) LS.delete('seat');
				handlers.onrefused(error);
			},
		});
	};
	open();
	return {
		reconnect() {
			unsubscribe();
			if (connection) release(connection);
			open();
		},
		close() {
			unsubscribe();
			if (connection) release(connection);
		},
	};
}
