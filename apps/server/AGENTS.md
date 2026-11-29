# Server (`@repo/server`)

- A Bun server that holds no game. It answers `GET /api/status` and serves the built UI (`apps/ui/build`) with gzip for `bun run start`.
- Multiplayer does not pass through it: a table lives in its players' browsers (`apps/ui/src/lib/session/`), which meet through the signaling Worker in `apps/signal`.
- `src/config.ts` reads `PORT` from `@repo/shared/env` once at startup.
