# Ticket to Ride — Full Rewrite Plan

Applying the architectural, engine, sync, playtest, and design-language lessons from **Pandemic Legacy: Season 0** (`~/code/boardgame-pandemic-legacy-season-0`) and **Pandemic Legacy: Season 2** (`~/code/boardgame-pandemic-legacy-season-2`) to **Ticket to Ride**.

---

## 1. Goals & Non-Negotiables

1. **Full feature parity** across all 6 maps (`usa`, `pennsylvania`, `europe`, `the-heart-of-africa`, `india`, `japan`), all 6 mechanics (`tunnels`, `stations`, `stocks`, `terrain-cards`, `bullet-trains`, `mandalas`) plus core `ferries`, solo play against deterministic bots, private multiplayer rooms, scoring, tie-breakers, end-game standings, and the world atlas map selector.
2. **Effect Stack rules engine (`@repo/game`)**: Pure, framework-free, deterministic engine using `immer` only (no XState, no Zod, no DOM, no `Math.random()` / `Date.now()`), with a single legality oracle (`reject()`), choice enumeration (`optionsFor()`), physical conservation invariant checking (`violations()`), explicit typed `PlayerView`, and an ordered `AnimationCue[]` stream.
3. **Fix every known correctness and security flaw by design**:
   - Separate public `playerId` from secret server-issued `sessionToken` (hashed in SQLite, sent via `Authorization: Bearer`, never placed in URLs, snapshots, or event payloads).
   - Replace placeholder redaction (fake red cards and `private-ticket-1` IDs) with a first-class typed `PlayerView` used everywhere (server, solo, UI, playtest).
   - Gate host-chosen RNG seeds behind explicit debug configuration; default seeds are cryptographically random and never exposed to players.
   - Validate complete persisted game structure on load (`parseSave()`), checking every field, map reference, conservation invariant, and mechanic state.
   - Support optional extra locomotives in route payments when chosen explicitly while keeping minimal-wild payment as the default choice.
4. **First-class playtest lab (`@repo/playtest`)**: In-process `GameHost`, low-token `PlayerView` packets, compact CLI expressions, live invariant auditing, deterministic `GameRecording` replay verification, manual `lab`/`play` CLI daemon, and `./scripts/play-game.ts`.
5. **Cohesive design language (`DESIGN.md`) & modular UI (`@repo/ui`)**: Single semantic token source (`theme.css` + `tokens.ts`), decomposed `GameScreen` driven reactively by `AnimationCue[]`, consolidated storage/session client with `DEBUG_ID` preservation, and removal of blanket `a11y_` warning suppression.
6. **Lean, fast rule tests**: Port all decided-rule tests per `~/code/ai-files/skills/tests/SKILL.md` (millisecond, in-process, public-interface, plain-sentence rule names; zero browser/UI/flaky tests).

---

## 2. Networking Decision: Authoritative Bun Server + Patch Sync vs Host-Authoritative WebRTC P2P

### Decision: **Keep the Authoritative Bun Server + SQLite, and adopt Season 2's Structural Patch Sync + Typed `PlayerView` + `AnimationCue` Streaming.**

### Justification

1. **Competitive hidden information vs cooperative open information**:
   - Pandemic Legacy (Season 0 and Season 2) is a cooperative game where all players share information and trust the host browser; Season 2's `docs/principle-framework.md` explicitly skips state redaction for that reason.
   - Ticket to Ride is **competitive with critical hidden information**: train hands, destination tickets, opening offers, Pennsylvania stock shares, train/destination/terrain deck orders, and the RNG seed. In host-authoritative P2P, the host's browser holds the complete unredacted state (including opponents' secret tickets and hands), breaking secrecy even accidentally via DevTools or local storage.
   - An authoritative server runs `@repo/game` centrally and projects a strict `PlayerView` per authenticated viewer—neither host nor guests ever receive hidden opponent data or deck order.
2. **Deployment fit (`~/code/home-mac/src/repoConfig.ts`)**:
   - Ticket to Ride is not yet registered in `~/code/home-mac`, but the user's home server already hosts hidden-information games (`hanabi`, `phantom-ink`) as single Apple `container` apps (`bunWorkspaceServer` / `nodeClientServer`) with SQLite mounted at `/data/<app>.sqlite`.
   - Keeping a single Bun server serving both `/api/*` and the static SvelteKit SPA (`apps/ui/build`) matches `phantom-ink` (`bunWorkspaceServer`) with zero extra infrastructure—no Cloudflare Workers account, no Wrangler signaling Durable Object, and no STUN/TURN NAT traversal failure modes on corporate or mobile networks.
3. **Persistence, reloads, and idempotency**:
   - SQLite WAL persistence survives host disconnects, browser reloads, and server restarts without dropping the table.
   - Idempotent action submission (`actionId` + `expectedRevision` + client outbox) handles packet loss and retries cleanly.
4. **What we adopt directly from Season 2 networking**:
   - **Structural JSON patch sync (`StateFeed` / `StateMirror`)**: Each live viewer stream keeps a per-viewer `StateFeed<RoomSnapshot>` and transmits compact structural patches (`Patch[]`) plus viewer-projected `AnimationCue[]` after the initial full snapshot. Clients apply patches via `StateMirror<RoomSnapshot>`, preserving object identity on untouched subtrees so Svelte 5 updates only what changed.
   - **Header-authenticated streaming (Fetch-SSE)**: Instead of `EventSource` (which cannot send headers and forced credentials into query parameters), the client opens a streaming `fetch('/api/rooms/:code/events', { headers: { Authorization: 'Bearer <token>' } })` connection. Credentials never appear in URLs, HTTP 401/403/404 errors are surfaced immediately, gzip compression works end-to-end, and multiple tabs in one browser work cleanly via `?DEBUG_ID=<tag>`.
   - **Clean separation of state lifecycles**: Authoritative game state (`@repo/game`), room/seating/session state (`@repo/server`), and ephemeral UI/animation choreography (`@repo/ui`) never bleed into each other.

---

## 3. Monorepo Package Layout

Matching Pandemic Legacy: Season 0's clean workspace split:

```text
ticket-to-ride/
├── DESIGN.md                       # Living design language (Grand Railway Atlas)
├── docs/
│   └── rewrite-plan.md             # This plan
├── .github/workflows/ci.yml        # Parallel CI: lint:check, typecheck, test, build
├── packages/
│   ├── game/                       # @repo/game — Pure Effect Stack rules engine (immer only)
│   │   ├── AGENTS.md
│   │   ├── package.json            # dependencies: { immer }
│   │   └── src/
│   │       ├── index.ts
│   │       ├── stack.ts            # Reusable Effect Stack engine (from Season 0)
│   │       ├── rng.ts              # Mulberry32 deterministic PRNG (draft-safe)
│   │       ├── ids.ts              # Core types & constants (colors, cards, IDs)
│   │       ├── route-graph.ts      # Shared graph adjacency & Dijkstra shortest path
│   │       ├── patch.ts            # Structural diff & applyPatches (preserving identity)
│   │       ├── state.ts            # GameState (v6), EffectFrame, Phase, Command, GameEvent, Save
│   │       ├── maps/
│   │       │   ├── types.ts
│   │       │   ├── validate.ts     # Pure TS map graph validator (all map-schema rules)
│   │       │   ├── define.ts       # defineGameMap (fail-fast at import time)
│   │       │   ├── registry.ts     # One entry per line (git union merge)
│   │       │   ├── index.ts
│   │       │   ├── usa.ts
│   │       │   ├── pennsylvania.ts
│   │       │   ├── europe.ts
│   │       │   ├── the-heart-of-africa.ts
│   │       │   ├── india.ts
│   │       │   └── japan.ts
│   │       ├── mechanics/
│   │       │   ├── types.ts        # Module augmentation + Effect Stack mechanic hooks
│   │       │   ├── registry.ts     # One entry per line (git union merge)
│   │       │   ├── index.ts
│   │       │   ├── tunnels.ts
│   │       │   ├── stations.ts
│   │       │   ├── stocks.ts
│   │       │   ├── terrain-cards.ts
│   │       │   ├── bullet-trains.ts
│   │       │   └── mandalas.ts
│   │       ├── engine.ts           # reject(), applyCommand(), runAutoFrame(), pruneWait(), gameEngine, parseSave(), validateCommand()
│   │       ├── options.ts          # optionsFor(), routePayments(), legalRoutes() via reject()
│   │       ├── view.ts             # Typed PlayerView & MechanicView projections (zero fake placeholders)
│   │       ├── timeline.ts         # AnimationCue[] derivation + projectCuesForViewer()
│   │       ├── invariants.ts       # violations(state) physical conservation & bounds audit
│   │       ├── bots.ts             # Deterministic bots (chooseBotCommand, playBotTurns, botPlannedRoutes)
│   │       ├── events.ts           # cityName, routeName, describeMechanicEvent, formatGameEvent
│   │       ├── record.ts           # GameRecording + replayRecording()
│   │       └── scenarios.ts        # Deterministic debug/QA scenarios
│   └── shared/                     # @repo/shared — Wire contracts, sync, Zod schemas, env
│       ├── AGENTS.md
│       ├── package.json            # dependencies: { @repo/game, zod }
│       └── src/
│           ├── index.ts
│           ├── env.ts              # env-manager generated (unchanged)
│           ├── room.ts             # Public RoomSnapshot, SessionCredentials, SyncMsg, API request/response types
│           ├── sync.ts             # StateFeed<T> & StateMirror<T> (from Season 2)
│           └── schemas.ts          # Strict Zod request/body validators
├── apps/
│   ├── server/                     # @repo/server — Authoritative Bun HTTP + SQLite + Fetch-SSE
│   │   ├── AGENTS.md
│   │   └── src/
│   │       ├── index.ts
│   │       ├── config.ts           # Fail-fast startup config (PORT, DB path, ENABLE_DEBUG_SEEDS)
│   │       ├── auth.ts             # Cryptographic sessionToken generation + SHA-256 hashing + public playerId minting
│   │       ├── room-store.ts       # SQLite WAL (sessions, rooms, room_members, accepted_game_actions) + parseSave()
│   │       ├── room-service.ts     # Room lifecycle, auth checks, gameEngine stepping, idempotency
│   │       ├── room-streams.ts     # Per-viewer StateFeed<RoomSnapshot> Fetch-SSE + gzip + cues + heartbeats
│   │       └── app.ts              # HTTP routes + static SPA serving + gzip
│   ├── playtest/                   # @repo/playtest — In-process playtest lab & CLI daemon
│   │   ├── README.md
│   │   ├── lab                     # Executable daemon launcher
│   │   ├── play                    # Executable player CLI client
│   │   └── src/
│   │       ├── host.ts             # In-process GameHost (multi-map, live violations, recording, replay)
│   │       ├── commands.ts         # Compact expression parser -> @repo/game Command
│   │       ├── serialize.ts        # Low-token PlayerView + delta log + optionsFor packet renderer
│   │       ├── daemon.ts           # Local HTTP daemon for multi-shell manual playtesting
│   │       ├── lab-cli.ts
│   │       ├── play-cli.ts
│   │       └── runner.ts           # Automated multi-player / bot playtest runner
│   └── ui/                         # @repo/ui — SvelteKit SPA (Svelte 5 + Tailwind v4)
│       ├── AGENTS.md
│       └── src/
│           ├── routes/
│           │   ├── theme.css       # Single source of truth for visual tokens
│           │   ├── layout.css
│           │   ├── +page.svelte
│           │   ├── setup/+page.svelte
│           │   ├── game/+page.svelte
│           │   ├── lobby/+page.svelte
│           │   ├── room/[code]/+page.svelte
│           │   └── debug/game/+page.svelte
│           └── lib/
│               ├── design/tokens.ts        # Typed semantic token registry
│               ├── session/                # Consolidated storage, DEBUG_ID, bearer auth, room-client, fetch-SSE StateMirror, outbox
│               ├── game/                   # Decomposed tabletop UI + cue-driven AnimationController
│               ├── maps/                   # Preserved 6-map board art, layouts, atlas
│               └── mechanics/              # 6 mechanic UI plugins migrated to PlayerView
└── scripts/
    ├── play-game.ts                # Executable playtest runner CLI
    ├── maps-check.ts               # Updated for @repo/game + violations() + PlayerView
    ├── maps-layout.ts              # Updated for @repo/game
    ├── validate-maps.ts            # Updated for @repo/game
    ├── lint-tailwind-classes.ts
    └── shot.ts
```

---

## 4. `@repo/game` Effect Stack Engine Design

### 4.1 Stack Frames & Execution Model

`state.stack` is the single source of truth for execution state. Coarse `phaseOf(state)` reads the top wait frame of `state.stack`:

- **Core Wait Frames** (`isWaitFrame === true`):
  - `{ t: 'wait-opening-tickets' }` — Every player in `state.openingTicketOffers` may submit `keep-opening-tickets` in any order. Automatically pruned by `pruneWait` once `Object.keys(state.openingTicketOffers).length === 0`, revealing `{ t: 'wait-turn' }` beneath!
  - `{ t: 'wait-turn' }` — Start of active player's turn (0 draws taken). Legal commands: draw train card (face-up or deck), draw destination tickets, claim route, mechanic `turn`/`draw` actions, or `pass` (only if `!hasTurnAction(state)`).
  - `{ t: 'wait-second-draw' }` — Active player took 1 non-locomotive card draw. Automatically pruned by `pruneWait` if `!canDrawAnyCard(state)` (which falls straight into `{ t: 'end-turn' }`!). Legal commands: draw second non-locomotive train card (face-up or deck) or mechanic `draw` action.
  - `{ t: 'wait-ticket-selection'; playerId: PlayerId; ticketIds: TicketId[]; minimum: number }` — Active player drew mid-game destination tickets and must keep at least `minimum`.
  - `{ t: 'game-over'; winnerIds: PlayerId[] }` — Terminal wait frame; all commands rejected.
- **Mechanic Wait Frames** (declared via module augmentation on `MechanicFrameMap`):
  - `{ t: 'wait-tunnel'; playerId: PlayerId; claim: ClaimRouteCommand; payment: ClaimPayment; revealed: TrainCard[]; extra: number }` — Pushed when a tunnel reveal adds `extra > 0` matching cards. Resolves via `pay-tunnel` or `abandon-tunnel`, then pops into `{ t: 'end-turn' }`.
- **Core Auto Frames** (`isWaitFrame === false`, resolved synchronously inside `resolveStack`):
  - `{ t: 'refill-market' }` — Refills `faceUpTrainCards` to 5 from deck/reshuffled discard, and redraws the 5-card market whenever ≥ 3 face-up locomotives appear (subject to the ≥ 3 non-locomotive cards rule and 1000-redraw safety cap).
  - `{ t: 'end-turn' }` — Runs `refill-market`, updates/triggers `finalRound` (respecting mechanic `holdsFinalRound` / `triggersFinalRound`), either pushes `{ t: 'finalize-game' }` when `finalRound.turnsRemaining === 0` or advances `currentPlayerIndex`, increments `turnNumber`, and pushes `{ t: 'wait-turn' }`.
  - `{ t: 'finalize-game' }` — Computes longest path, ticket completion, Globetrotter bonus, mechanic `scoring()` bonuses, tie-breakers (`finalScore` → `completedTickets` → mechanic `tiebreak` → `longestRouteBonus`), sets `finalResults`, pushes `{ t: 'game-over', winnerIds }`.

Notice how clean turn transitions become:

- Starting a game initializes `stack = stackFromSequence({ t: 'refill-market' }, { t: 'wait-opening-tickets' }, { t: 'wait-turn' })` and immediately runs `resolveStack` so the opening market is dealt deterministically through the exact same pipeline.
- Drawing a first non-locomotive card emits `{ t: 'refill-market' }`, `{ t: 'wait-second-draw' }`, `{ t: 'end-turn' }`: if the deck+discard+mechanic draws run dry after the first draw, `pruneWait` automatically prunes `wait-second-draw` and `end-turn` runs immediately!
- Drawing a face-up locomotive emits `{ t: 'refill-market' }`, `{ t: 'end-turn' }`.
- Claiming a tunnel emits `{ t: 'wait-tunnel', ... }`, `{ t: 'end-turn' }` (or completes directly and emits `{ t: 'end-turn' }` if `extra === 0`).
- Passing checks if all `players.length` most recent actions are `pass`; if so, emits `{ t: 'finalize-game' }`, else `{ t: 'end-turn' }`.

### 4.2 Commands & Single Legality Oracle (`reject()`)

Every player command explicitly carries `playerId: PlayerId`:

```ts
export type ClaimRouteCommand = {
	type: 'claim-route';
	playerId: PlayerId;
	routeId: RouteId;
	paymentColor: TrainColor;
	locomotives?: number;
	options?: ClaimOptions;
};

export type CoreCommand =
	| { type: 'keep-opening-tickets'; playerId: PlayerId; ticketIds: TicketId[] }
	| { type: 'keep-tickets'; playerId: PlayerId; ticketIds: TicketId[] }
	| { type: 'draw-destination-tickets'; playerId: PlayerId }
	| { type: 'draw-face-up'; playerId: PlayerId; index: number }
	| { type: 'draw-train-deck'; playerId: PlayerId }
	| ClaimRouteCommand
	| { type: 'pass'; playerId: PlayerId };

export type Command = CoreCommand | MechanicCommand;
```

`reject(state: GameState, cmd: Command): string | null` is the **sole** legality oracle:

- Validates top wait frame vs command type.
- Validates actor (`cmd.playerId` must have a pending opening offer during `wait-opening-tickets`, or equal `currentPlayer(state).id` during `wait-turn`, `wait-second-draw`, `wait-ticket-selection`, or mechanic wait frames).
- Validates every core rule (deck non-empty, no face-up locomotive on second draw, double-route parallel limits by player count, no self-double claim, train piece count, route color, ferry locomotive minimum, hand card availability, optional extra locomotives ≤ `route.length`, valid unique offered tickets ≥ minimum, `pass` only when `!hasTurnAction(state)`).
- Delegates to mechanic `checkAction` / `validateClaim`.
- `optionsFor(state, playerId)` generates candidate commands and filters exclusively through `reject(state, cmd) === null`.
- `validateCommand(mapId, playerId, raw)` strictly parses untrusted client action payloads (stripping unknown fields, enforcing bounds, binding authenticated `playerId` server-side so a client can NEVER forge another player's `playerId`!).

### 4.3 Typed `PlayerView` (Zero Fake Placeholders)

`viewFor(state: GameState, viewerId: PlayerId): PlayerView`:

- Never exposes `seed`, `rngState`, `trainDeck` contents, `trainDiscard` contents (only counts — wait: `trainDeckCount`, `trainDiscardCount`), `destinationDeck` contents (only `destinationDeckCount`), opponent hands (only `handCount`), opponent tickets (only `ticketCount` and `completedTicketCount`; full `tickets` revealed only when `phase.type === 'game-over'`), opponent opening offers (only `openingPendingPlayerIds`), or opponent mid-game ticket offers (`ticketOffer` is `null` for non-owners, with `ticketOfferCount` visible on phase).
- `self`: full `hand`, `tickets`, `completedTickets`, `openingOffer` for `viewerId`.
- `events`: `ProjectedGameEvent[]` where `keep-tickets` strips `ticketIds` for non-owners, and mechanics project their own private events (e.g. `stocks` strips `company`/`dummyCompany` for non-owners during play).
- `mechanics`: `MechanicViewMap` — typed per-mechanic viewer projection (e.g., `stocks` exposes `{ taken, myShares, shareCounts, allHoldings? /* on game-over */, dummy?: { count, revealed? } }`; `terrain-cards` exposes `{ deckCount, discardCount, faceUp, held }`; `stations` exposes `{ cities }`; `bullet-trains` exposes `{ supply, progress, routes }`).
- `legal`: precomputed summary hints (`canDrawTrainCards`, `canDrawTickets`, `mustPass`, `canDrawFaceUpIndices`) derived from `reject()`, so the UI never re-implements rules.

### 4.4 `AnimationCue[]` Stream

`buildAnimationCues(before: GameState, after: GameState, cmd: Command, trace: readonly EffectFrame[]): AnimationCue[]` emits ordered cues from the transition, and `projectCuesForViewer(cues, viewerId)` redacts any private card/ticket/share details for other viewers (e.g. blind deck draw omits `card` for opponents; `ticket-completed` is only delivered to the owner).

### 4.5 Complete Save Validation (`parseSave`)

`parseSave(raw: unknown): Save` strictly validates:

- `version === 6`, valid registered `mapId`, non-empty `seed`, finite uint32 `rng.state`, non-empty valid `stack` of recognized `EffectFrame`s.
- Players array length valid for `map.players`, unique IDs and colors, non-negative integer scores/trains/hand counts, valid map ticket IDs.
- `claimedRoutes` keys exist on `map`, values are valid player IDs, parallel limits respected.
- `faceUpTrainCards`, `trainDeck`, `trainDiscard`, `destinationDeck`, `openingTicketOffers` contain only valid enum/map IDs.
- Mechanic states validated via each mechanic's `validateState(state, map)`.
- `violations(state)` returns zero errors (physical piece and card conservation holds!).

### 4.6 Rules & Tests Migration (All 6 Maps & 6 Mechanics)

Port every decided-rule test from `packages/shared/src/**/*.test.ts` into `packages/game/src/`:

- `stack.test.ts` — Effect Stack LIFO/FIFO scoping, `interrupt`, `pruneWait`, session listeners, runaway-loop guard.
- `engine.test.ts` — All classic USA setup, turn rules, destination tickets, train card edge cases (3-loco refresh, empty deck reshuffle, short market restock, exhausted piles, blind vs face-up loco, pass & all-pass termination), route payments (including explicit extra locomotives), double-route limits across 2/3/4/5 players, final round trigger & turn count, longest continuous path, scoring & tie-breakers, `parseSave` rejection of corrupted/invalid saves, `violations()` conservation, `viewFor()` redaction (zero leakage of secrets), `AnimationCue[]` emission, `diff`/`applyPatches` roundtrip, and `GameRecording` deterministic replay.
- `maps/validate.test.ts` — All 6 map-schema integrity tests (separate country endpoints, inset positions, reversed duplicates, France crossings, parallel limits, transport/claim modes).
- `maps/europe.test.ts` — Long ticket dealing & box return, ferries, 8-space scoring.
- `mechanics/tunnels.test.ts`, `stations.test.ts`, `stocks.test.ts`, `terrain-cards.test.ts`, `bullet-trains.test.ts`, `mandalas.test.ts` — Every rulebook rule test preserved and verified against `gameEngine.step()`, `viewFor()`, and `violations()`.

---

## 5. `@repo/shared` & `@repo/server` Design

### 5.1 Identity & Session Security (Fixing Impersonation by Design)

SQLite schema in `apps/server/src/room-store.ts`:

- `sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)`
- `rooms (code TEXT PRIMARY KEY, phase TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`
- `room_members (room_code TEXT NOT NULL, player_id TEXT NOT NULL, current INTEGER NOT NULL, PRIMARY KEY (room_code, player_id))`
- `accepted_game_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, room_code TEXT NOT NULL, action_id TEXT NOT NULL, player_id TEXT NOT NULL, action_json TEXT NOT NULL, resulting_revision INTEGER NOT NULL, accepted_at TEXT NOT NULL, UNIQUE (room_code, action_id))`

Auth flow:

1. Client sends `Authorization: Bearer <sessionToken>` if it already holds one.
2. On `POST /api/rooms` or `POST /api/rooms/:code/join`, if no valid session token is provided, the server generates:
   - `playerId`: `p_<12-char-alnum>` (public identifier, safe to appear in `room.players`, `room.hostId`, `game.players`, logs).
   - `sessionToken`: 32 random bytes base64url (secret credential).
   - Stores `sha256(sessionToken) -> playerId` in `sessions` and returns `{ ok: true, room, credentials: { playerId, sessionToken } }`.
3. Every authenticated endpoint (`GET /api/rooms/current`, `GET /api/rooms/:code`, `GET /api/rooms/:code/events`, `POST /api/rooms/:code/*`) requires `Authorization: Bearer <sessionToken>`, resolves `token_hash -> playerId`, and binds `playerId` authoritatively to every action (`validateCommand(mapId, authenticatedPlayerId, body.action)`).
4. **Impersonation is impossible by construction**: knowing any other player's `playerId` from a room snapshot grants zero access; presenting a `playerId` as a bearer token returns `401 Unauthorized`.

### 5.2 Seeds & Debug Boundary

- Room `seed` is ALWAYS generated server-side via `crypto.randomUUID()` by default and NEVER included in `RoomSnapshot.settings`.
- Custom seeds (`debugSeed`) are accepted ONLY when `config.enableDebugSeeds` is enabled (`ENABLE_DEBUG_SEEDS=1` or `NODE_ENV !== 'production'`), rejected with `403` in production otherwise.

### 5.3 Patch-Synced Fetch-SSE Streaming

- `GET /api/rooms/:code/events` authenticates via `Authorization: Bearer <sessionToken>`.
- Each subscriber owns a `StateFeed<RoomSnapshot>` initialized with the viewer's initial `RoomSnapshot` (`event: snapshot`, `{ t: 'snapshot', seq: 1, room }`).
- On every state change (`publish(room, cues)`), each subscriber computes `feed.next(projectRoom(room, viewerId))`:
  - Sends `{ t: 'patch', seq, patch, cues: projectCuesForViewer(cues, viewerId) }` (or full snapshot if needed), sync-flushed over per-connection gzip with 25s heartbeats and slow-consumer eviction (`MAX_QUEUED_EVENTS = 8`).
- Client's `RoomStream` consumes the Fetch `ReadableStream`, applies messages via `StateMirror<RoomSnapshot>`, forwards `cues` straight to the UI `AnimationController`, and reconnects with exponential backoff on drop or `'lost'` seq gap.

---

## 6. `@repo/playtest` Playtest Lab Design

Modeled on Season 0's `apps/playtest`:

- **`GameHost`** (`apps/playtest/src/host.ts`):
  - Creates or resumes any map (`usa`, `pennsylvania`, `europe`, `the-heart-of-africa`, `india`, `japan`) with 2–5 seats (any mix of scripted bots, CLI humans, or external agents).
  - Drives `@repo/game` `createGameSession()` directly in memory (zero HTTP server required).
  - `getStatePacket(playerId)` renders a concise, viewer-redacted state summary (hand, tickets, market, claimed counts, mechanic status, unread delta events, unread table chat, and exact legal moves from `optionsFor()`).
  - `execute(playerId, exprOrCommand)` parses compact expressions (`keep:t1,t2`, `draw:deck`, `draw:faceup:0`, `claim:<routeId> <color> [wilds] [options]`, `tickets`, `station:<city> <color> [wilds]`, `tunnel:pay <wilds>`, `tunnel:abandon`, `terrain:deck`, `terrain:0`, `pass`) OR raw JSON commands, steps `gameEngine`, runs `violations()`, appends to `GameRecording`, and persists `latest.json` save!
  - `verifyReplay()` replays the entire `GameRecording` from initial save and asserts bit-for-bit identical final results and zero invariant violations.
- **Manual CLI Daemon (`./apps/playtest/lab` & `./apps/playtest/play`)**:
  - `./apps/playtest/lab start --map europe --players 2 --seed demo --fresh`
  - `./apps/playtest/play --as p1 status` / `do keep:...` / `do draw:deck` / `inspect board` / `inspect routes` / `chat "good luck"`
  - `./apps/playtest/lab stop`
- **Automated Runner (`./scripts/play-game.ts`)**:
  - `./scripts/play-game.ts --map usa --players 3 --seed 42` — plays a full in-process game using `GameHost`, prints turn-by-turn summary or final standings, checks `violations()` on every move, verifies `replayRecording()`, and writes run artifacts (save + recording) if `--run <name>` is passed.

---

## 7. `DESIGN.md` & `@repo/ui` Design

1. **`DESIGN.md` (Grand Railway Atlas & Vintage Travel Ephemera)**:
   - Codifies Ticket to Ride's tactile tabletop aesthetic: warm parchment/linen ephemera for lobby/atlas/tickets paired with a deep slate-teal tabletop desk framing bright painted maps, overlapping paper destination tickets, physical card fan, brass/enamel score seals, and crisp inline symbology.
   - Single token source of truth: `apps/ui/src/routes/theme.css` + `apps/ui/src/lib/design/tokens.ts` (surfaces, inks, train-card hues, player-color hues, signals, shadows, motion curves/durations, named z-index stack).
   - Preserves `AGENTS.md`'s tabletop rules (no phone-specific map modes, no hidden city labels, no section labels for ticket/hand/market areas) while keeping all entry pages (`/`, `/setup`, `/lobby`, `/room/[code]`) clean and usable without horizontal overflow across desktop (1440×900), portrait tablet (820×1180), and phone widths (390×844).
2. **`GameScreen` Decomposition**:
   - `GameScreen.svelte` shrinks from 2,300 lines into a clean tabletop shell accepting `view: PlayerView`, `cues: readonly AnimationCue[]`, `cueVersion: number`, and `send(action)`.
   - `animation-controller.svelte.ts`: Reactive cue sequencer consuming `AnimationCue[]` for card flights, market slot replacements/refreshes, claim carriage flights, and ticket completion celebrations — with strict cancellation tokens on reset/navigation/reload so stale promises never leak or re-animate!
   - Extracted components: `MarketTray.svelte`, `HandFan.svelte`, `TicketRail.svelte`, `FinalStandings.svelte`, plus preserved `GameBoard.svelte`, `TrainCard.svelte`, `DestinationCard.svelte`, `RoutePayment.svelte`, `TravelJournal.svelte`, `PlayerPlaque.svelte`, `TicketSelection.svelte`, `CardFlight.svelte`, `ClaimFlight.svelte`, `TicketCelebration.svelte`.
   - `RoutePayment.svelte` reads legal payments from `@repo/game`'s `routePayments()` and allows toggling extra locomotives when legal, while defaulting to least-wild payment.
3. **Consolidated Session & Storage Layer (`apps/ui/src/lib/session/`)**:
   - `storage.ts`: Safe storage wrapper with in-memory fallback when storage is disabled, cleanly namespaced by `?DEBUG_ID=<id>`, preserving `DEBUG_ID` across all navigation links (including `/setup` and `/game`).
   - `room-client.ts`: Bearer-authenticated HTTP client storing `{ playerId, sessionToken }` separately per `DEBUG_ID`.
   - `room-stream.ts`: Fetch-SSE consumer backed by `StateMirror<RoomSnapshot>`, delivering immutable views + `AnimationCue[]` to `/room/[code]`.
   - `outbox.ts`: Persistent idempotent move outbox (ported with tests).
4. **All 6 Maps & 6 Mechanic UIs**:
   - Keep all `apps/ui/static/game-assets/` artwork, `apps/ui/src/lib/maps/*`, and `apps/ui/src/lib/game/board/*` layout/solver/sprite engines intact, updating imports to `@repo/game`.
   - Migrate all 6 `apps/ui/src/lib/mechanics/*` plugins to typed `PlayerView` + `@repo/game` (eliminating fake red-card / hidden-placeholder checks).
5. **Accessibility**:
   - Remove blanket `warningFilter: warning => !warning.code.startsWith('a11y_')` from `apps/ui/svelte.config.js` and fix real keyboard/ARIA/label warnings cleanly.

---

## 8. Work Breakdown for `claude-opus-5-5` Worktree Children

Dependencies flow cleanly in 3 waves with zero overlapping edits inside any parallel wave:

### Wave 1 — Core Engine Foundation (1 child)

- **Chunk 1 (`@repo/game`)**:
  - Owns: `packages/game/**`, root `package.json` (workspace/deps), `tsconfig.json` (path alias `@repo/game`).
  - Builds the complete `immer`-only Effect Stack engine, `rng`, `route-graph`, `patch`, `maps/*` (all 6 maps + pure `validate.ts`), `mechanics/*` (all 6 mechanics + ferries on Effect Stack), `engine.ts` (`reject`, `gameEngine`, `parseSave`, `validateCommand`), `options.ts`, `view.ts`, `timeline.ts`, `invariants.ts`, `bots.ts`, `events.ts`, `record.ts`, `scenarios.ts`, `packages/game/AGENTS.md`, and ports all ~85 pure-logic rule tests.
  - Leaves existing `packages/shared`, `apps/server`, and `apps/ui` untouched so existing checks remain green while `@repo/game` is verified in isolation (`bun test packages/game`, `bun check`).

### Wave 2 — Server/Shared & Playtest Lab (2 children in parallel)

Branches from the merged Wave 1 commit:

- **Chunk 2 (`@repo/shared` + `@repo/server`)**:
  - Owns: `packages/shared/**` (replacing legacy `game.ts`/`maps`/`mechanics` with lean wire contracts `room.ts`, `sync.ts`, `schemas.ts`, preserving `env.ts`), `apps/server/**` (auth separation, SQLite sessions/rooms/actions, `room-service.ts` on `@repo/game`, `room-streams.ts` Fetch-SSE patch+cues streaming, debug-only seeds, `config.ts`, `app.ts`, `room.test.ts`, `auth.test.ts`, `sync.test.ts`), and `packages/shared/AGENTS.md`, `apps/server/AGENTS.md`.
- **Chunk 3 (`@repo/playtest` + `scripts/play-game.ts`)**:
  - Owns: `apps/playtest/**` (`host.ts`, `commands.ts`, `serialize.ts`, `daemon.ts`, `lab-cli.ts`, `play-cli.ts`, `runner.ts`, `lab`, `play`, `README.md`, `package.json`, `tsconfig.json`, `playtest.test.ts`) and `scripts/play-game.ts`.
  - Depends strictly on `@repo/game` (zero overlap with Chunk 2).

### Wave 3 — Design Language, Modular UI, Scripts, CI & Docs (1 cohesive child)

Branches from the merged Wave 2 commit:

- **Chunk 4 (`DESIGN.md` + `@repo/ui` + `scripts/` + CI + docs)**:
  - Owns: `DESIGN.md`, `apps/ui/**` (tokens in `theme.css` + `tokens.ts`, `lib/session/*`, decomposed `GameScreen` + cue-driven `AnimationController` + `MarketTray` + `HandFan` + `TicketRail` + `FinalStandings`, all 6 maps & 6 mechanic UIs on `PlayerView`, routes `/`, `/setup`, `/game`, `/lobby`, `/room/[code]`, `/debug/game`, remove blanket `a11y_` suppression in `svelte.config.js`), `scripts/{maps-check,maps-layout,validate-maps}.ts`, `.github/workflows/ci.yml`, `lefthook.yml`, root `package.json`, `AGENTS.md`, `.claude/skills/add-map/SKILL.md`, `PROJECT_STATUS.md`.
  - Verifies `bun run typecheck`, `bun run test`, `bun run lint:check`, `bun run build`, and `bun run maps:check`.

---

## 9. Coordinator Integration & End-to-End Verification Plan

After merging each wave and reviewing every diff:

1. Run full checks: `bun run lint:check`, `bun run typecheck`, `bun run test`, `bun run build`, `bun run maps:check`.
2. Exercise the playtest lab end-to-end:
   - Run `./scripts/play-game.ts` across maps with invariant & replay verification.
   - Start `./apps/playtest/lab`, play real commands through `./apps/playtest/play`, and stop cleanly.
3. Start the real built app (`bun run start`) and play end-to-end in the browser:
   - Full solo game against bots from `/` → `/setup` → `/game` → opening tickets → drawing cards → claiming routes → drawing tickets → game over standings.
   - Full multiplayer game across two tabs (`?DEBUG_ID=alice` and `?DEBUG_ID=bob`) from `/lobby` → create & join room → verify impersonation rejection (using peer's public `playerId` fails auth) → ready & start → play through to game over → reload recovery.
   - Inspect all 6 maps and mechanic UIs via `/debug/game`.
   - Check layout and usability at desktop (1440×900), portrait tablet (820×1180), and phone width (390×844); fix anything broken.
4. Push `ticket-ride-rewrite`, open a PR via `pull_request_create`, monitor CI + automatic Codex review via `watch_pull_request` (`until: "merged"`) and `pr-ship`, fix every real finding, and merge only once green and fully verified.
