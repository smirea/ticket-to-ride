import { parseSave, toSave, type GameSession, type Save } from '@repo/game';
import { LS } from './storage';

const SOLO_SAVE_KEY = 'single-player';

export type SoloSave = { save: Save } | { corrupt: true } | null;

/** The saved solo game, checked in full by `parseSave`; a save that fails the check is reported, never loaded. */
export function loadSoloSave(): SoloSave {
	const raw = LS.storage().getItem(SOLO_SAVE_KEY);
	if (raw === null) return null;
	try {
		return { save: parseSave(JSON.parse(raw)) };
	} catch {
		return { corrupt: true };
	}
}

export function hasSoloSave(): boolean {
	const saved = loadSoloSave();
	return saved !== null && 'save' in saved;
}

/** False when the browser keeps the save only for this tab. */
export function storeSoloSave(session: GameSession): boolean {
	const encoded = JSON.stringify(toSave(session));
	LS.storage().setItem(SOLO_SAVE_KEY, encoded);
	try {
		return globalThis.localStorage?.getItem(`${LS.prefix}${SOLO_SAVE_KEY}`) === encoded;
	} catch {
		return false;
	}
}

export function clearSoloSave(): void {
	LS.storage().removeItem(SOLO_SAVE_KEY);
}
