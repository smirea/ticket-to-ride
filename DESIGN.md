# Design Language: Ticket to Travel

> **How to use and enforce this document**
> This is the living design vision for Ticket to Travel: the physical metaphor, the period visual language, information density, interaction rules, motion and the tradeoffs behind every surface.
>
> Whenever you build or change an interface, interaction or animation:
>
> 1. **Check existing components in `apps/ui/` first.** Reuse or extend an established pattern before adding a new one.
> 2. **Follow `DESIGN.md` and push back when a request conflicts with it.** Name the conflict so we decide whether to keep the guideline or change `DESIGN.md` and refactor the affected surfaces. Never drift silently.
> 3. **Keep `DESIGN.md` current.** Update it in the same change whenever the design language evolves.
> 4. **Use semantic names.** Raw colors, font families, shadows, motion curves and z-index layers live in one place, [apps/ui/src/routes/theme.css](apps/ui/src/routes/theme.css), typed for code in [apps/ui/src/lib/design/tokens.ts](apps/ui/src/lib/design/tokens.ts). Never repeat raw values in this document or in shared UI chrome.

---

## 1. Product Vision & Audience

- **Friends around one table, or one player against patient rivals.** Private rooms with a four-letter code and solo games against deterministic bots. No accounts, public lobbies or matchmaking; the craft budget goes into the table itself.
- **The whole table at a glance.** Desktop and tablets, landscape and portrait, from 768px wide: board, tickets, hand, market and every player's plaque fit one screen without page scrolling. Phones are out of scope for the game table; the entry pages (home, setup, lobby, room) stay readable at phone width without sideways scrolling.
- **Faithful to the box, native to the screen.** Every map keeps its printed rules, cities and routes. The screen adds what cardboard cannot: legal routes lighting up for a hovered card, ticket paths traced on the board, a logbook of every move, exact payments.
- **One crafted default.** One light linen table, one pace control for rival moves, the system's reduced-motion preference respected. No theme or layout toggles.

---

## 2. A Tabletop Brought to Life

The goal is **a physical railway game laid out on a table**, not a web dashboard with a map in it.

- **Physical objects everywhere.** Destination tickets are paper with perforated stubs, train cards are card stock with rounded corners, the market is an enamel tray with brass fittings, scores sit on brass seals, players sit behind portrait plaques, the current action is one small paper ticket.
- **Object permanence: things move, they never pop.** A drawn card flies from the market or the deck into the hand, opening its slot in the fan before it lands. Claimed carriages fly from the hand to their route; another player's carriages arrive along the route one by one. Kept tickets slide from the offer onto the rail. A completed ticket lifts off the rail, its path is traced on the board, it is stamped and tucked back on top. The market deals its replacements one card at a time, and a three-locomotive reset visibly sweeps the tray first.
- **Overlapping, not boxed.** Held tickets overlap on a rail and fan out on hover; train cards overlap in a fan whose spacing adapts to the hand. Neither area carries a section label: the objects say what they are.
- **The board is the hero.** Painted terrain fills its column at its own aspect ratio. City labels always show and choose the free side at the board's on-screen scale; there is no reduced or hidden-label mode.

---

## 3. Period Aesthetic & Single Token Source of Truth

The visual identity is the **early 20th-century grand railway atlas and its travel ephemera**: engraved relief maps, printed timetables, punched paper tickets, enamel signage, brass fittings and railway company share certificates. It is warm and tactile, inked rather than glowing, and avoids both modern flat SaaS chrome and faux-antique clutter.

All concrete values live in [apps/ui/src/routes/theme.css](apps/ui/src/routes/theme.css); [apps/ui/src/lib/design/tokens.ts](apps/ui/src/lib/design/tokens.ts) types them and maps `@repo/game` ids (player colors, train cards, route paints) to them. SVG fills and inline styles take `cssVar(...)` or the helpers `playerColor`, `routeColor` and `cardColor`; code that needs a duration reads it with `motionMs`.

### Materials & Surfaces

- **Linen table (`--surface-table`, `--surface-table-glow`, `--surface-table-edge`, `--surface-page`):** the warm cloth everything rests on, with `--ink-table`, `--ink-primary`, `--ink-muted` and `--ink-faint`.
- **Paper & card stock (`--surface-paper`, `--surface-ticket`, `--surface-ticket-aged`, `--surface-card-stock`, `--surface-field`):** tickets, dialogs, settings sheets, form fields; edged by `--border-paper`, `--border-paper-strong`, `--border-ticket` and inked with `--ink-paper`, `--ink-paper-muted`, `--ink-sepia`.
- **Enamel tray & brass (`--surface-tray`, `--surface-tray-deep`, `--surface-tray-well`, `--border-tray`, `--brass`, `--brass-deep`):** the market tray, deck counters and seals.

### Railway identities

- **Player colors (`--player-*` for pieces on the board, `--player-*-ink` for plaques, names and text):** each seat's color is reinforced by its portrait and name, never color alone.
- **Route paint (`--route-*`) and train card faces (`--card-*`):** the printed board colors and the card faces that pay for them. A card always carries its color symbol as well as its hue.

### Typography roles

- **`--font-ui`:** controls, labels, rules text.
- **`--font-display`:** condensed headings and city names.
- **`--font-serif`:** numerals on seals and counters, page headlines, the ticket summary.

### Signals

- **`--signal-focus`:** one keyboard focus ring everywhere.
- **`--signal-positive`, `--signal-warning`, `--signal-danger`:** connection state, readiness, errors. Errors are toasts over the table, never modal.
- **Actions:** `--action-rail` for the one primary step of an entry page, `--action-primary` for dialog confirmation.

### Elevation, motion & stacking

- **Shadows (`--shadow-paper`, `--shadow-lifted`, `--shadow-print`, `--shadow-ticket`, `--shadow-dialog`, `--shadow-tray`, `--drop-card`, `--drop-card-lifted`, `--drop-flight`):** physical heights, from paper lying flat to a card in flight.
- **Motion (`--duration-fast`, `--duration-standard`, `--duration-deliberate`, `--duration-flight`, `--ease-paper`, `--ease-flight`).**
- **Stacking (`--z-*`):** named layers from `--z-raised` through the sidebar, tray, header, toasts, journal, payment chooser and card flights. Never a bare z-index number.

---

## 4. Information Density

- **Show, don't tell, and never both.** State lives in placement, counts on seals, highlighted routes and moving pieces. The one sentence of prose on the table is the action ticket ("Your move", "Draw one more card", "Maya is playing").
- **Resting state is play essentials only:** board, plaques (score, trains, cards, tickets), ticket rail, hand, market and the route-scoring card.
- **Depth one hover away.** Hovering a card lights the routes it can pay for, with their cost and points; hovering a route lifts the cards it would spend; hovering a city pulls its tickets to the top of the rail; hovering a ticket traces it on the board; the logbook previews each move's route.
- **Grouped results.** Final standings show routes, tickets, longest trail and each map's bonuses (Globetrotter, Pennsylvania shares as one total with each railroad as detail, Europe's unused stations, India's mandalas, Japan's bullet track).

---

## 5. Standing Interaction Rules

- **Hover to inspect, click to act.** Cheap repeatable moves are one click: drawing a card, claiming a route with a single sensible payment. Touch and pen always confirm a claim in the payment chooser, because a tap can land on the wrong route.
- **Least-wild payment by default, extra locomotives by choice.** The payment chooser offers the least-wild payment of each color; a stepper adds locomotives on top when the rules allow it. Pinning the locomotive card in the hand opens the chooser with one extra locomotive.
- **Single legality oracle.** Every legal target, enabled button and payment comes from `@repo/game`: `reject()` through `viewReject`, `viewRoutePayments` and the other `view*` helpers, all computed from the viewer's `PlayerView`. UI code never re-implements a rule and never sees hidden information.
- **Mechanics plug in, they do not fork the table.** A map's mechanic adds parts through `MechanicUi` (board layers, claim options, sidebar actions, plaque badges, ticket stamps, a floating phase panel) instead of editing `GameScreen`.
- **One canonical component per physical object.** `TrainCard`, `DestinationCard`, `PlayerPlaque`, `ShareCertificate`, `TerrainCard`: the same component in the hand, the market, flights, the logbook and `/debug/game`.
- **Accessible by construction.** Real buttons for every action, keyboard focus on the board's routes and cities, labelled regions, and no blanket accessibility-warning suppression: `bun --filter @repo/ui check` stays at zero warnings.

---

## 6. Motion

- **Cue-driven choreography.** `@repo/game` advances synchronously and emits ordered `AnimationCue[]` (`packages/game/src/timeline.ts`); the browser that hosts the table sends them just ahead of the room they animate, and each browser keeps the ones its player may see. `apps/ui/src/lib/game/animation-controller.svelte.ts` plays them: it masks what is still in flight before the new view renders, then sequences flights, market deals and arrivals. It never infers animations from state diffs or history length, and a reset, navigation or reload cancels every pending step through a token.
- **Paper weight.** Cards and tickets slide with a slight lift and settle; seals stamp; trays deal. Routine moves stay brisk; completing a ticket earns a deliberate pause.
- **Rivals wait for the table.** Solo bots move only once the table is idle, at the chosen pace.
- **Reduced motion means no movement**, not slower movement: state changes land instantly.

---

## 7. State Architecture

1. **Authoritative game state:** `@repo/game` `GameState`, never sent to a client. Players see `PlayerView` and their projected cues only.
2. **Room and session state:** the room (`packages/shared/src/room.ts`) lives in its players' browsers, with no server: one hosts it, the rest mirror it, and another carries on when the host leaves (`apps/ui/src/lib/session/`). A browser keeps its player id, its one seat and the room as it last held it.
3. **Ephemeral UI state:** hover, pins, open panels and animation masks live in components and the animation controller; nothing of it is saved or sent.

Browser storage goes through `apps/ui/src/lib/session/storage.ts`, which falls back to memory when storage is refused and namespaces every key by `?DEBUG_ID=`, which navigation preserves.

---

## 8. Guiding Tradeoffs

| We choose                                     | Over                                 | Why                                                       | Accepted tradeoff                                   |
| --------------------------------------------- | ------------------------------------ | --------------------------------------------------------- | --------------------------------------------------- |
| **A tabletop that moves (object permanence)** | Instant pop-in                       | The game reads as cardboard and paper, legible and alive  | Flight choreography and masks in the UI layer       |
| **Single token source (`theme.css`)**         | Hardcoded colors and fonts           | One place to tune, no drift between components            | Discipline to reject raw literals                   |
| **Desktop and tablet table, 768px and up**    | A phone layout                       | The board, hand, market and tickets must be seen together | Phones only get the entry pages                     |
| **Engine-backed view helpers**                | UI-side rule shortcuts               | The UI can never offer a move the server refuses          | A rebuilt rules state per view, memoized            |
| **Cue-driven animation**                      | Diffing states to guess what changed | Identical playback for solo, rooms and reconnects         | The client coordinates choreography from the stream |
| **Least-wild default payments**               | Listing every payment                | One-click claims for the common case                      | Extra locomotives sit behind a stepper or a pin     |

---

## 9. Anti-Patterns to Reject on Sight

1. **Silent drift** from this document instead of pushing back or updating it.
2. **Raw styling literals** for surfaces, inks, player or card colors, shadows, durations or z-index in shared chrome.
3. **Vanishing objects:** cards, tickets or carriages blinking in or out instead of moving between piles.
4. **Section labels and helper prose** on the ticket rail, hand or market, or anything that tells what the table already shows.
5. **Phone-specific table modes:** hidden city labels, a collapsed map, a scrolling hand.
6. **Split-brain rules:** legality checks, payment maths or scoring written in UI code instead of read from `@repo/game`.
7. **Placeholder secrets:** fake cards or ticket ids standing in for hidden information; hidden data is absent from `PlayerView`, never disguised.
8. **Scroll boxes and truncation** where the layout should fit, and animations that keep running while reduced motion is on.
