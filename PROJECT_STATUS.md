# Ticket to Ride — development status

Updated 2026-11-28.

## Scope and architecture

- Six playable maps (USA, Pennsylvania, Europe, Heart of Africa, India, Japan) for solo play against bots and private multiplayer rooms, each with its own player range. Players pick a map on a painted world atlas.
- Desktop and tablet table, minimum width 768px, including portrait tablets: physical tabletop, overlapping tickets, card fan, fitted market, compact action ticket. Entry pages also fit phone width. The design language is `DESIGN.md`; tokens live in `apps/ui/src/routes/theme.css`.
- `@repo/game` (`packages/game`): an immer-only Effect Stack rules engine. `reject()` is the single legality oracle, `optionsFor()` enumerates legal commands, `violations()` audits card, piece and share conservation, `viewFor()` builds the typed `PlayerView`, `buildAnimationCues()`/`projectCuesForViewer()` the animation stream, `parseSave()` checks a stored game completely, and `GameRecording`/`replayRecording()` replay a game exactly. Maps and mechanics plug in through registries and hooks.
- `@repo/shared`: wire contracts (`RoomSnapshot` with the viewer's `PlayerView`, `SessionCredentials`, stream events), `StateFeed`/`StateMirror` patch sync and Zod request schemas.
- `@repo/server`: authoritative Bun server with SQLite (WAL) sessions, rooms, members and accepted actions. Public `playerId`s are separate from secret bearer session tokens (stored hashed). Streams are Fetch-SSE with per-viewer structural patches, projected cues, gzip and heartbeats. Custom seeds need `ENABLE_DEBUG_SEEDS`.
- `@repo/ui`: SvelteKit SPA rendering only `PlayerView` in solo and multiplayer. `GameScreen` is a shell over `TicketRail`, `GameBoard`, `HandFan`, `MarketTray`, `RoutePayment`, `FinalStandings` and `TravelJournal`; a cue-driven animation controller plays flights, market deals, claims and celebrations. `lib/session/` holds storage (with `DEBUG_ID` namespacing and memory fallback), the bearer room client, the Fetch-SSE mirror stream, the move outbox and solo saves.
- `@repo/playtest`: in-process playtest lab, CLI daemon and `./scripts/play-game.ts`.
- Maps are `GameMap` objects built from `rules/map-<id>/map.json` plus tickets and rule overrides (`packages/game/src/maps`). New maps follow `.claude/skills/add-map/SKILL.md`; `bun run maps:check`, `maps:layout`, `rules:validate` and `shot` are the verification tools.

## Implemented

- [x] Complete USA cities, routes, destination tickets, train deck, deterministic dealing, opening selection, and returned-ticket handling.
- [x] Legal train draws, locomotive restrictions, market refresh, discard reshuffling, and exhausted-pile behavior.
- [x] Colored/gray route claims, payment validation, train limits, route scores, and double-route restrictions.
- [x] Destination completion, final-round order, longest continuous trail, ticket scoring, tie breakers, and final standings.
- [x] Deterministic bots that pursue destination paths and complete games across the supported player counts.
- [x] Solo setup, automatic save/resume, restart, bot pacing, settings, and debug scenarios.
- [x] Multiplayer create/join/leave, host settings, readiness consensus, start, authoritative turns, live snapshots, finished games, and explicit abandonment.
- [x] Viewer-specific projections of private hands, tickets, offers, decks, and ticket-history details. This does not yet provide protection against identity impersonation or predictable seeds; see remaining work.
- [x] Board route selection, payment choice, card draws, ticket previews, completion celebrations, structured journal, and final results.
- [x] Current original atlas/card/ticket artwork, retained player portraits, and attributed train sprites.
- [x] Solo new-game URL cleanup and unavailable parallel-route interaction handling exist in the current UI. The turn instruction now lives in the ticket sidebar rather than beneath the hand fan.

## Completed review follow-up

Each requested point is recorded in its own commit.

- [x] Bot legality: share train-draw availability across the engine, bots, and UI. Bots no longer choose face-up cards when both train piles are exhausted; regression coverage checks continued play with ordinary cards and locomotives still displayed.
- [x] Multiplayer idempotency: persist an unconfirmed move in per-room/per-identity session storage before sending it. Bounded automatic retries, explicit retry, and reload recovery reuse its original action ID, payload, and expected revision. Reject new moves while one is unconfirmed; clear definitively rejected moves and refresh the snapshot.
- [x] Server action checks: accept identical retries even after the revision changes, reject an action ID reused with a different payload, and reject new stale-revision actions before applying them.
- [x] Journal/history: replace English-string parsing and positional history matching with typed events. Group by player ID and turn; record exact payments at acceptance; project kept-ticket identities only to their owner.
- [x] Graph logic: consolidate adjacency/path traversal, move connection tests into shared code, and remove the board's duplicated parallel-route rule.
- [x] Dead code/assets: remove unused TanStack Query setup and dependency, `gameReducer`, test-only JSON serialization wrappers, and destination discard state. Remove 48 obsolete asset files totaling about 8.1 MiB while retaining all 55 active runtime assets.
- [x] Pre-commit staging: lint and format selected staged files and automatically restage fixes. Keep formatting separate from code linting so documentation-only commits work.
- [x] Replace historical status claims with the current implementation, verification evidence, and remaining work.

## Verification

- [x] 75 tests pass, including full deterministic replay, final scoring, room persistence/recovery, private event projection, lost-acknowledgment retries, reload recovery of unconfirmed requests, stale revisions, resolved payments, duplicate player names, and graph traversal through zero-cost owned cycles.
- [x] An additional 100 seeded all-bot games complete across 2–5 players after the graph changes.
- [x] UI and server typechecks pass. Svelte reports no errors or warnings under the current configuration; accessibility warnings are still globally suppressed.
- [x] Oxlint and formatting checks pass for application/shared source, scripts, and changed configuration.
- [x] Production build passes. Adapter-static still prints its existing fallback/index overwrite warning.
- [x] Verify every active runtime asset exists after cleanup.
- [x] Browser smoke test: claim San Francisco–Los Angeles, observe 4 points and 42 remaining trains, see the sibling marked unavailable, and inspect the journal's exact three-purple-card payment. Retained artwork renders without browser console errors.
- [x] Browser multiplayer smoke test: connect to a live two-player room, keep two opening tickets through the revisioned action path, hand off selection to the other player, inspect owner-visible destination history, and reload to the same live room state without browser console errors.

## Audit follow-up (2026-10-25)

- [x] Mid-turn destination draws survive save/restore; previously every room read reset them into the opening phase.
- [x] Market restocks at end of turn after reshuffles; Salt Lake City–Denver color matches the printed board, checked by a test against `rules/map-usa/map.json`.
- [x] Bots rank tickets by remaining path cost and draw new tickets once theirs are done or blocked (average score 87.7 → 90.1 over 400 seeded games).
- [x] Server normalizes submitted actions, caps request bodies, sends SSE heartbeats, drops stalled subscribers, serves 404 for missing assets, gzips static files, and runs in production mode for `bun run start`.
- [x] Finished rooms no longer trap members as their current room. Leave and start are idempotent. Hosts can remove lobby players, and departing players' streams close.
- [x] Room page retries failed loads with backoff and recovers from EventSource giving up after HTTP errors.
- [x] Solo play: no re-animated board on reload, bots wait for animations and Settings, touch taps confirm claims, New game cannot resend a stale move.
- [x] Ticket art and portraits resized to display size (about 2.5 MB less). Pre-commit runs staged lint and format, typecheck (including `scripts/`), tests and the Tailwind class lint in parallel; there is no pre-push hook.
- [x] A pass action exists only when nothing can be drawn or claimed; if every player passes in a row the game is scored.
- [x] API JSON and event streams are gzipped. The event stream shares one sync-flushed gzip stream per connection: a seeded 5-player game drops from 7.2 MB to 409 KB per viewer.
- [x] Git history rewritten without rulebook PDFs/PNGs and old `artifacts/` and `docs/` copies: pack size 1.13 GiB → about 20 MiB. Those files stay local and ignored.

## Multiple maps (2026-10-26)

- [x] Map registry, rule overrides, separate and shared city positions, parallel-route limits from map data, ferries, long tickets, globetrotter bonus and mechanic hooks; a table of actions replaces the XState machine.
- [x] Generic board renderer: per-map board size, generated route curves with lanes, angle-aware city clearance, a bend solver, label placement and a layout check (overlaps, covered cities, crossings, slivers, clipped labels). Tickets without painted art are drawn from the terrain.
- [x] World atlas map selection with flag pins and map details in solo setup and room settings; rooms store the map and its seat range.
- [x] Europe (stations, tunnels, long tickets), Pennsylvania (stock shares, 2-player dummy), Heart of Africa (terrain cards, separate country spots), India (Mandala bonus) and Japan (shared bullet trains, insets), each built by its own thread from the add-map playbook.
- [x] Verification: 125 tests; `maps:check` plays 25 seeded all-bot games per player count on every map with deterministic replay, server parsing and redaction; two API clients played a full multiplayer game on each new map through the live server using only their redacted views.

## UI pass across all maps (2026-10-26)

- [x] Every map checked at 1920×1080, 1440×900, 1024×768 and 820×1180: tall boards get a column sized to their shape, wide boards span portrait tablets at their natural height, ticket offers spread into a grid under full-width boards, and city labels choose the free side at the board's on-screen scale.
- [x] Mechanic claim choices sit beside the payment chooser; grouped score lines (Pennsylvania shares); readable sea and land names on every board; mechanic logbook rows read like moves and preview their route.
- [x] Fixed: Japan's logbook printed "[object Object]" (now caught by maps:check), Tailwind's `outline` utility drew a box over the map preview (now caught by `lint:check`), setup stacked on landscape tablets, 0-point seals on bullet routes.

## Rewrite (2026-11-28)

- [x] `@repo/game` replaces the legacy `packages/shared` engine (deleted with its maps, mechanics and room projection). Save version 6; earlier solo saves are not migrated and start a new game.
- [x] Separate public player ids from secret session credentials; bearer tokens are hashed server-side and never appear in URLs, snapshots or events.
- [x] Host-chosen seeds are a debug capability (`ENABLE_DEBUG_SEEDS` on the server, `?debug=1` or `?DEBUG_ID=` in the room form); default seeds are random and never leave the server.
- [x] `parseSave()` validates complete persisted game structure, mechanic state and conservation before any save or room loads.
- [x] `PlayerView` replaces placeholder redaction everywhere (server, solo, UI, playtest).
- [x] The payment chooser defaults to the least-wild payment per color and lets the player spend extra locomotives through a stepper (or by pinning the locomotive card).
- [x] `GameScreen` decomposed; animations follow the engine's `AnimationCue` stream with cancellation on reset and navigation.
- [x] Storage consolidated with an in-memory fallback, `DEBUG_ID` preserved through every link and the setup form.
- [x] Blanket accessibility-warning suppression removed; the UI check reports no warnings.
- [x] View helpers in `@repo/game` answer the UI's rule questions; a rule test checks them against `reject()` on every map.
- [x] CI runs lint, typecheck, tests and the build.

## Remaining work

### UI validation

- [ ] Keyboard, focus, contrast and screen-reader passes beyond the compiler's accessibility checks.
- [ ] Repeat portrait-tablet and full-game browser regression checks for ticket selection, draws, claims, celebrations, results and refresh; multiple full human playthroughs remain outstanding.
- [ ] Exercise actual network interruptions and multi-tab interactions end to end.
- [ ] Move the remaining one-off color literals inside artwork components (ticket art, plaques, journal, room page) onto tokens where they are shared chrome.

### Optional future features

- [ ] Live-room debug save/load/reset tooling.
- [ ] Spectator flow and simultaneous-join stress testing.
- The 18 remaining boards in `rules/` (their mechanics are listed in each `map.json`); tunnels and stations are already reusable.
- Account authentication and matchmaking remain outside the current implementation scope.
