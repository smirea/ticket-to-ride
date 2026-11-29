# Signaling Worker (`@repo/signal`)

- A Cloudflare Worker that only introduces the browsers at a table to one another. It mounts `handleSignal` and the `SignalHub` Durable Object from `@stefan.inc/game-networking/worker` and holds no game.
- It runs open: knowing a room's four-letter code is what lets a player in.
- `bun run dev` at the root starts it under `wrangler dev` on `DEV_SIGNAL_PORT`, and the UI's dev server passes `/signal` to it. A built UI reaches it at `SIGNAL_URL`.
- It is not deployed anywhere yet.
