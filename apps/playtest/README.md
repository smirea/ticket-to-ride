# Playtest lab (`@repo/playtest`)

Plays real `@repo/game` games in memory, with no server and no UI. Every accepted command is checked with `violations()` and appended to a `GameRecording`, and a game can be replayed exactly from that recording. Players only ever see their `PlayerView`: other players' hands, tickets and shares, the deck orders and the seed never reach a state packet.

## Automated games: `./scripts/play-game.ts`

```bash
./scripts/play-game.ts --map usa --players 3 --seed demo      # one game, summary table
./scripts/play-game.ts --map all --players 2 --seed smoke     # every map that seats 2
./scripts/play-game.ts --map europe --verbose                 # print every move
./scripts/play-game.ts --map japan --players 4 --bots 4       # bots only
./scripts/play-game.ts --map europe --seed demo --run demo    # write apps/playtest/runs/demo/europe/
./scripts/play-game.ts --save apps/playtest/runs/demo/europe/saves/latest.json   # finish a stored game
```

Seat `p1` is a scripted player. It picks seeded moves from `optionsFor()` and plays them as compact expressions, so every game also checks that `formatCommandExpr` and `parseCommandExpr` round-trip. The other seats are bots (`--bots` defaults to `players - 1`). After the game the runner replays the recording and checks that it reaches the same final state, that the state has no violations and that its save parses. The script exits 1 if any game fails those checks and 2 if the arguments are invalid. A run directory holds `saves/initial.json`, `saves/latest.json`, `recording.json`, `actions.jsonl` (one recorded step plus its expression per line) and `chat.jsonl`.

## Manual play: `./apps/playtest/lab` and `./apps/playtest/play`

`lab` starts a small local daemon (Bun HTTP on an ephemeral `127.0.0.1` port) that holds one `GameHost`, so each terminal or agent can play its own seat:

```bash
./apps/playtest/lab start --map europe --players 2 --bots 1 --seed demo --fresh
./apps/playtest/play --as p1 status                  # state packet: table, hand, tickets, new events, chat, legal commands
./apps/playtest/play --as p1 do keep all
./apps/playtest/play --as p1 do claim wien-budapest-1 red
./apps/playtest/play --as p1 inspect routes open     # also: inspect board, inspect log 20
./apps/playtest/play --as p1 chat "good luck"
./apps/playtest/play verify                          # replay the recording against the live game
./apps/playtest/lab status
./apps/playtest/lab stop
```

- Seats are `p1`…`pN`; the last `--bots` seats are bots (default 0). Bots move on their own after every `do`. Use `do … --no-bots` to stop them, and `play bots` to let them move again.
- `lab start` writes `apps/playtest/.active-run.json` and keeps the game in `apps/playtest/runs/<run>` (default run `lab`). Restarting without `--fresh` replays `actions.jsonl` and checks that it reaches `saves/latest.json` again. `--save <path>` starts from a stored `Save`.
- `status`, `do` and `inspect` print text; add `--json` for the structured `StatePacket`. A rejected move exits 1 and prints why, along with the legal commands. A move that breaks an invariant exits 3.

## Move expressions

```
keep <t1,t2,...> | keep all      opening or drawn destination tickets (picked by the phase)
draw deck | draw <0-4>           also draw:deck, draw:face-up:2
tickets                          draw destination tickets
claim <route> [color] [locos] [--stock <railroad>] [--dummy <railroad>] [--double [locos]]
station <city> <color> [locos]   Europe
tunnel pay [locos] | tunnel abandon
terrain deck | terrain <0-1>     The Heart of Africa
pass
raw <json>                       any engine command; the caller is always the actor
```

`[color]` may be left out on a colored route. `[locos]` left out means the fewest locomotives the hand allows. The packet's command list shows every legal command in a short form. Claims are folded to one line per route, listing each payment color with its locomotive range.

## In-process API

```ts
import { GameHost } from './src/host';

const host = GameHost.create({ mapId: 'europe', seed: 'demo', players: 3, bots: 2 });
host.stepBots();
host.getStatePacket('p1').text; // or .packet for JSON; reading marks events and chat as seen
host.execute('p1', 'keep all'); // or a raw Command
host.verifyReplay(); // { ok, steps, matches, saveParses, problems }
GameHost.resume(saveJson); // continue any stored Save
GameHost.open(runDir); // reopen a run directory from its recording
```
