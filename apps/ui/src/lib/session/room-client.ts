import { PLAYER_COLORS } from '@repo/game';
import type {
	CreateRoomRequest,
	CurrentRoomResponse,
	JoinRoomRequest,
	RoomDepartureResponse,
	RoomPlayerProfile,
	RoomResponse,
	RoomSnapshot,
	SessionCredentials,
	SetReadyRequest,
	SubmitGameActionRequest,
	UpdateRoomSettingsRequest,
} from '@repo/shared/protocol';
import { preserveDebugId, readJson, removeItem, writeJson } from './storage';

export { preserveDebugId } from './storage';

const CREDENTIALS_KEY = 'ticket-to-ride:session:v2';
const PROFILE_KEY = 'ticket-to-ride:profile:v2';
const REQUEST_TIMEOUT_MS = 15_000;

export class RoomApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

function isCredentials(value: unknown): value is SessionCredentials {
	return (
		typeof value === 'object' &&
		value !== null &&
		'playerId' in value &&
		typeof value.playerId === 'string' &&
		value.playerId.length > 0 &&
		'sessionToken' in value &&
		typeof value.sessionToken === 'string' &&
		value.sessionToken.length > 0
	);
}

function loadCredentials(): SessionCredentials | null {
	const value = readJson(CREDENTIALS_KEY);
	return isCredentials(value) ? { playerId: value.playerId, sessionToken: value.sessionToken } : null;
}

function saveCredentials(credentials: SessionCredentials): void {
	writeJson(CREDENTIALS_KEY, { playerId: credentials.playerId, sessionToken: credentials.sessionToken });
}

export function clearSessionCredentials(): void {
	removeItem(CREDENTIALS_KEY);
}

export function hasSessionCredentials(): boolean {
	return loadCredentials() !== null;
}

/** The public id this browser plays as, once a room has issued it a session. */
export function getStoredPlayerId(): string | null {
	return loadCredentials()?.playerId ?? null;
}

/** `Bearer <token>` for the stored session, or null without one. The token never goes into a URL. */
export function authorizationHeader(): string | null {
	const credentials = loadCredentials();
	return credentials ? `Bearer ${credentials.sessionToken}` : null;
}

export function loadPlayerProfile(): RoomPlayerProfile | null {
	const value = readJson(PROFILE_KEY);
	if (typeof value !== 'object' || value === null || !('name' in value) || !('color' in value)) return null;
	const { name, color } = value as Record<string, unknown>;
	if (typeof name !== 'string' || !name.trim()) return null;
	if (!(PLAYER_COLORS as readonly unknown[]).includes(color)) return null;
	return { name: name.trim(), color: color as RoomPlayerProfile['color'] };
}

export function savePlayerProfile(profile: RoomPlayerProfile): void {
	writeJson(PROFILE_KEY, { name: profile.name.trim(), color: profile.color });
}

export function normalizeRoomCode(value: string): string {
	return value
		.toUpperCase()
		.replace(/[^A-Z2-9]/g, '')
		.slice(0, 6);
}

export function roomPageUrl(code: string): string {
	return preserveDebugId(`/room/${normalizeRoomCode(code)}`);
}

export function roomPath(code: string, command?: string): string {
	return `/api/rooms/${encodeURIComponent(normalizeRoomCode(code))}${command ? `/${command}` : ''}`;
}

type Ok<T> = Extract<T, { ok: true }>;

async function request<T>(path: string, body?: object): Promise<Ok<T>> {
	const headers = new Headers({ Accept: 'application/json' });
	const authorization = authorizationHeader();
	if (authorization) headers.set('Authorization', authorization);
	if (body !== undefined) headers.set('Content-Type', 'application/json');
	let response: Response;
	try {
		response = await fetch(path, {
			method: body === undefined ? 'GET' : 'POST',
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch {
		throw new RoomApiError('Could not reach the game server.', 0);
	}
	// The stored session is gone (expired, or the server's database was reset); a new one is issued on join.
	if (response.status === 401) clearSessionCredentials();
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new RoomApiError(
			response.ok ? 'The server sent an invalid response.' : 'The request failed.',
			response.status,
		);
	}
	if (!response.ok || !isOk(payload)) {
		throw new RoomApiError(errorOf(payload) ?? 'The request failed.', response.ok ? 502 : response.status);
	}
	return payload as Ok<T>;
}

function isOk(value: unknown): value is { ok: true } {
	return typeof value === 'object' && value !== null && 'ok' in value && value.ok === true;
}

function errorOf(value: unknown): string | undefined {
	return typeof value === 'object' && value !== null && 'error' in value && typeof value.error === 'string'
		? value.error
		: undefined;
}

// Joining with a token the server no longer knows is answered with 401; the retry without it starts a new session.
async function entering(path: string, body: object): Promise<RoomSnapshot> {
	const hadToken = hasSessionCredentials();
	let response: Ok<RoomResponse>;
	try {
		response = await request<RoomResponse>(path, body);
	} catch (error) {
		if (!(error instanceof RoomApiError && error.status === 401 && hadToken)) throw error;
		response = await request<RoomResponse>(path, body);
	}
	if (response.credentials) saveCredentials(response.credentials);
	return response.room;
}

/** The room this browser is seated in, or null when it has no session or no current room. */
export async function getCurrentRoom(): Promise<RoomSnapshot | null> {
	if (!hasSessionCredentials()) return null;
	try {
		return (await request<CurrentRoomResponse>('/api/rooms/current')).room;
	} catch (error) {
		if (error instanceof RoomApiError && error.status === 401) return null;
		throw error;
	}
}

export async function getRoom(code: string): Promise<RoomSnapshot> {
	if (!hasSessionCredentials()) throw new RoomApiError('Join this room from the lobby first.', 401);
	return (await request<RoomResponse>(roomPath(code))).room;
}

export function createRoom(body: CreateRoomRequest): Promise<RoomSnapshot> {
	return entering('/api/rooms', body);
}

export function joinRoom(code: string, body: JoinRoomRequest): Promise<RoomSnapshot> {
	return entering(roomPath(code, 'join'), body);
}

export async function leaveRoom(code: string): Promise<RoomSnapshot | null> {
	return (await request<RoomDepartureResponse>(roomPath(code, 'leave'), {})).room;
}

export async function abandonRoom(code: string): Promise<RoomSnapshot> {
	return (await request<RoomResponse>(roomPath(code, 'abandon'), {})).room;
}

export async function setRoomReady(code: string, ready: boolean): Promise<RoomSnapshot> {
	const body: SetReadyRequest = { ready };
	return (await request<RoomResponse>(roomPath(code, 'ready'), body)).room;
}

export async function updateRoomSettings(code: string, body: UpdateRoomSettingsRequest): Promise<RoomSnapshot> {
	return (await request<RoomResponse>(roomPath(code, 'settings'), body)).room;
}

export async function removeRoomPlayer(code: string, playerId: string): Promise<RoomSnapshot> {
	return (await request<RoomResponse>(roomPath(code, 'remove'), { playerId })).room;
}

export async function startRoom(code: string): Promise<RoomSnapshot> {
	return (await request<RoomResponse>(roomPath(code, 'start'), {})).room;
}

export async function submitRoomAction(
	code: string,
	body: SubmitGameActionRequest,
): Promise<{ room: RoomSnapshot; acceptedActionId: string }> {
	const response = await request<RoomResponse>(roomPath(code, 'actions'), body);
	return { room: response.room, acceptedActionId: response.acceptedActionId ?? body.actionId };
}
