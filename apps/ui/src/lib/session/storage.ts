import type { PlayerId } from '@repo/game';
import type { RoomPlayerProfile } from '@repo/shared/protocol';
import type { Room } from '@repo/shared/room';
import {
	createLocalStorage,
	DEBUG_ID_PARAM,
	debugIdFromSearch,
	preserveDebugId,
	type StorageAdapter,
	type StorageLike,
} from '@stefan.inc/local-storage';
import { createSvelteLocalStorage } from '@stefan.inc/local-storage/svelte';

export { DEBUG_ID_PARAM, preserveDebugId };
export type KeyValueStore = StorageAdapter;

export interface StoredSeat {
	code: string;
	state: Room | null;
	version: number;
}

export interface StoredPreferences {
	gameSpeed: 0 | 1 | 2;
}

export interface TicketToRideStorage {
	player: PlayerId | null;
	seat: StoredSeat | null;
	profile: RoomPlayerProfile | null;
	preferences: StoredPreferences;
}

/** The tab's debug identity from `?DEBUG_ID=` / `?debug_id=`, or null. */
export function debugId(): string | null {
	return debugIdFromSearch();
}

export const {
	LS,
	state: storage,
	ref: storageRef,
} = createSvelteLocalStorage<TicketToRideStorage>({
	namespace: 'ticket-to-ride',
	getDefaults: () => ({
		player: null,
		seat: null,
		profile: null,
		preferences: { gameSpeed: 1 },
	}),
});

function browserSessionStorage(): StorageLike | undefined {
	try {
		return globalThis.sessionStorage;
	} catch {
		return undefined;
	}
}

let sessionLS: ReturnType<typeof createLocalStorage<Record<string, unknown>>> | undefined;

export function keyValueStore(area: 'local' | 'session'): KeyValueStore {
	if (area === 'local') return LS.storage();
	sessionLS ??= createLocalStorage<Record<string, unknown>>({
		namespace: 'ticket-to-ride',
		...(browserSessionStorage() ? { store: browserSessionStorage() } : {}),
	});
	return sessionLS.storage();
}
