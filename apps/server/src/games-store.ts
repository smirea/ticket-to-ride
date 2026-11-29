import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GameHistoryEntry } from '@repo/shared/room';

export type StoredGame = GameHistoryEntry & { id: string };

export interface GamesStore {
	save(id: string, entry: GameHistoryEntry): void;
	list(): StoredGame[];
	close(): void;
}

/** Keeps finished games in SQLite, keyed by each game's shared id so repeats from multiple browsers are no-ops. */
export function openGamesStore(path: string): GamesStore {
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const db = new Database(path, { create: true });
	db.run(`
		CREATE TABLE IF NOT EXISTS games (
			id TEXT PRIMARY KEY,
			room_code TEXT NOT NULL,
			ended_at TEXT NOT NULL,
			entry TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS games_ended_at_idx ON games(ended_at);
	`);

	const insert = db.query('INSERT OR IGNORE INTO games (id, room_code, ended_at, entry) VALUES (?, ?, ?, ?)');
	const selectAll = db.query<{ id: string; entry: string }, []>('SELECT id, entry FROM games ORDER BY ended_at DESC');

	return {
		save(id, entry) {
			insert.run(id, entry.roomCode, entry.endedAt, JSON.stringify(entry));
		},
		list() {
			return selectAll.all().map(row => ({ ...(JSON.parse(row.entry) as GameHistoryEntry), id: row.id }));
		},
		close() {
			db.close();
		},
	};
}
