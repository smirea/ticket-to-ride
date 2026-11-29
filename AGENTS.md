# Stack

- Runtime: Bun API server
- Language: TypeScript, Svelte
- UI: SvelteKit SPA
- Styling: Svelte CSS with Tailwind CSS v4 available
- Multiplayer: peer to peer over WebRTC (`@stefan.inc/game-networking`)
- Linting: Oxlint + oxfmt
- Git Hooks: Lefthook

# Architecture

- `packages/game` (`@repo/game`): the deterministic Effect Stack rules engine, maps, mechanics, bots, `PlayerView` projection, `AnimationCue` timeline, saves and recordings. `reject()` is the single legality oracle; the UI asks it through the `view*` helpers. See `packages/game/AGENTS.md`.
- `packages/shared` (`@repo/shared`): what every browser at a table shares: the room and its rules (`room.ts`, `applyRoomCommand`), what a player may see of it (`projectRoomSnapshot`), the messages that cross the table (`protocol.ts`, `schemas.ts`) and the generated env reader (`env.ts`). See `packages/shared/AGENTS.md`.
- Multiplayer has no game server. A table lives in its players' browsers over `@stefan.inc/game-networking` (`~/code/game-networking`): one browser hosts the room and applies every command, the rest mirror it, and when the host leaves another carries on from the room it held. Players are trusted, so every browser holds the whole room and shows its player only their own view. Room codes are four letters. A networking fix that is not about this game is made in that package and released, never patched in here.
- `apps/signal` (`@repo/signal`): the Cloudflare Worker that introduces the browsers at a table. See `apps/signal/AGENTS.md`.
- `apps/server` (`@repo/server`): a Bun server that answers a status check, stores finished games reported idempotently under `/api/games` (`PUT /api/games/:id` via `handleGameReport`, `GET /api/games`), and serves the built UI for `bun run start`. See `apps/server/AGENTS.md`.
- `apps/ui` (`@repo/ui`): the SvelteKit SPA; Vite serves it in dev and proxies same-origin `/api/*` to Bun. See `apps/ui/AGENTS.md` and `DESIGN.md`.
- `apps/playtest` (`@repo/playtest`): the in-process playtest lab, CLI daemon and `./scripts/play-game.ts`. See `apps/playtest/README.md`.
- Maps are registered in `packages/game/src/maps` (engine) and `apps/ui/src/lib/maps` (board art); mechanics in `packages/game/src/mechanics` and `apps/ui/src/lib/mechanics`. To add a map, follow `.claude/skills/add-map/SKILL.md`.

# Checks

- The pre-commit hook (`lefthook.yml`) runs in parallel: `oxlint --fix` and `oxfmt` on the staged files, `bun run typecheck` (game, UI with accessibility warnings, server, playtest and `scripts/`), `bun run test`, and `bun run lint:tailwind` when a `.svelte` file is staged. There is no pre-push hook.
- CI (`.github/workflows/ci.yml`) runs `lint:check`, `typecheck`, `test` and `build` as parallel jobs.
- `bun run lint:check` lints and format-checks the whole repo.
- `bun run maps:check [id] [--games=<n>]` plays seeded bot games on every map and player count, checking invariants on every step, recording replay, save parsing, command parsing, per-viewer projections and board layout. It takes a while, so it is not in the hook: run it after changing a map, `rules/`, the engine, mechanics, bots or board layout. `bun run rules:validate` checks every `rules/map-*/map.json`.

# Environment

- Environment files are managed by `env-manager`.
- Keep `.env` tracked with harmless/default values and `.env.local` ignored for local values.

# Frontend

- `DESIGN.md` is the design language; follow it and keep it current. Colors, fonts, shadows, motion and z-index come from the tokens in `apps/ui/src/routes/theme.css` (typed in `apps/ui/src/lib/design/tokens.ts`).
- Design the game table exclusively for desktop and tablets (minimum layout width 768px), including portrait tablets. The entry pages (home, setup, lobby, room) must also stay usable without horizontal scrolling at phone width. Preserve the physical tabletop: overlapping paper tickets and card fan, fitted market tray, one small action ticket and minimal prose. Do not add phone layouts, hidden city labels, phone-specific map modes or section labels for the ticket/hand/market areas.

- Tailwind CSS v4 is wired through `@tailwindcss/vite`.
- Global styles are imported from `apps/ui/src/routes/layout.css`.
- Theme tokens live in `apps/ui/src/routes/theme.css`.
- Prefer Svelte component CSS for styling. Use Tailwind only for small inline layout utilities when that is simpler than adding a class.
- Multiplayer goes through `apps/ui/src/lib/session/room-client.ts`, whose functions the pages call as they would a server's; underneath is a `RoomConnection` to the table.

# Local Dev Hosts

- UI: ticket-to-ride.localhost -> 6090
