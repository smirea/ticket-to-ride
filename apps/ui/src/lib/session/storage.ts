/*
 * Browser storage that keeps working when the browser refuses it (private windows, disabled site data, quota): a
 * write that fails is kept in memory for the life of the tab instead. Every key is namespaced by `?DEBUG_ID=<tag>`,
 * so two tabs of one browser can sit at the same table as different players.
 */

export const DEBUG_ID_PARAM = 'DEBUG_ID';
const DEBUG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

export type StorageArea = 'local' | 'session';
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The tab's debug identity from `?DEBUG_ID=`, or null. */
export function debugId(): string | null {
	if (typeof location === 'undefined') return null;
	const value = new URLSearchParams(location.search).get(DEBUG_ID_PARAM)?.trim() ?? '';
	return DEBUG_ID_PATTERN.test(value) ? value : null;
}

/** `path` with this tab's `DEBUG_ID` carried over, so navigation keeps the same identity. */
export function preserveDebugId(path: string): string {
	const id = debugId();
	if (!id || typeof location === 'undefined') return path;
	const url = new URL(path, location.origin);
	url.searchParams.set(DEBUG_ID_PARAM, id);
	return `${url.pathname}${url.search}${url.hash}`;
}

const fallback: Record<StorageArea, Map<string, string | null>> = { local: new Map(), session: new Map() };

function backing(area: StorageArea): Storage | null {
	try {
		return area === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
	} catch {
		return null;
	}
}

function namespaced(key: string): string {
	const id = debugId();
	return id ? `${key}@${id}` : key;
}

export function readItem(key: string, area: StorageArea = 'local'): string | null {
	const full = namespaced(key);
	const memory = fallback[area];
	if (memory.has(full)) return memory.get(full) ?? null;
	try {
		return backing(area)?.getItem(full) ?? null;
	} catch {
		return null;
	}
}

/** False when only the in-memory copy holds the value, i.e. it will not survive a reload. */
export function writeItem(key: string, value: string, area: StorageArea = 'local'): boolean {
	const full = namespaced(key);
	try {
		const store = backing(area);
		if (!store) throw new Error('Storage is unavailable.');
		store.setItem(full, value);
		fallback[area].delete(full);
		return true;
	} catch {
		fallback[area].set(full, value);
		return false;
	}
}

export function removeItem(key: string, area: StorageArea = 'local'): void {
	const full = namespaced(key);
	// A removal that fails must still hide a value the browser kept.
	fallback[area].set(full, null);
	try {
		backing(area)?.removeItem(full);
		fallback[area].delete(full);
	} catch {}
}

export function readJson(key: string, area: StorageArea = 'local'): unknown {
	const raw = readItem(key, area);
	if (raw === null) return null;
	try {
		return JSON.parse(raw);
	} catch {
		return undefined;
	}
}

export function writeJson(key: string, value: unknown, area: StorageArea = 'local'): boolean {
	return writeItem(key, JSON.stringify(value), area);
}

/** One area as a `Storage`-shaped store, for code that takes one. */
export function keyValueStore(area: StorageArea): KeyValueStore {
	return {
		getItem: key => readItem(key, area),
		setItem: (key, value) => void writeItem(key, value, area),
		removeItem: key => removeItem(key, area),
	};
}
