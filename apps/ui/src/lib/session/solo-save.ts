import { parseSave, toSave, type GameSession, type Save } from '@repo/game';
import { readItem, removeItem, writeItem } from './storage';

const SOLO_SAVE_KEY = 'ticket-to-ride:single-player:v2';

export type SoloSave = { save: Save } | { corrupt: true } | null;

/** The saved solo game, checked in full by `parseSave`; a save that fails the check is reported, never loaded. */
export function loadSoloSave(): SoloSave {
	const raw = readItem(SOLO_SAVE_KEY);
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
	return writeItem(SOLO_SAVE_KEY, JSON.stringify(toSave(session)));
}

export function clearSoloSave(): void {
	removeItem(SOLO_SAVE_KEY);
}
