import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequestHandler } from './app';
import { loadConfig } from './config';
import { RoomService } from './room-service';
import { RoomStore } from './room-store';
import { RoomStreams } from './room-streams';

const config = loadConfig();
if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true });

const store = new RoomStore(config.databasePath);
const streams = new RoomStreams();
const service = new RoomService(store, streams, { enableDebugSeeds: config.enableDebugSeeds });
const fetch = createRequestHandler({ service, uiBuildPath: config.uiBuildPath });

const server = Bun.serve({
	development: config.development,
	idleTimeout: 120,
	maxRequestBodySize: 64 * 1024,
	port: config.port,
	fetch,
});

console.log(
	`server listening on http://${server.hostname}:${server.port}${config.enableDebugSeeds ? ' (debug seeds on)' : ''}`,
);
