# Server (`@repo/server`)

- A Bun server that holds no active games. It answers `GET /api/status`, stores finished games in SQLite (`apps/server/.cache/games.sqlite`) via `PUT /api/games/:id` (`handleGameReport` with `INSERT OR IGNORE`) and `GET /api/games`, and serves the built UI (`apps/ui/build`) with gzip for `bun run start`.
- Multiplayer does not pass through it: a table lives in its players' browsers (`apps/ui/src/lib/session/`), which meet through the signaling Worker in `apps/signal`. Each browser reports a completed game through `createGameReporter` and its `localStorage` outbox under the room's shared `gameId`.
- `src/config.ts` reads `PORT` from `@repo/shared/env` once at startup.
