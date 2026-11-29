import { createRequestHandler } from './app';
import { loadConfig } from './config';
import { openGamesStore } from './games-store';

const config = loadConfig();
const games = openGamesStore(config.databasePath);
const server = Bun.serve({
	development: config.development,
	port: config.port,
	fetch: createRequestHandler({ uiBuildPath: config.uiBuildPath, games }),
});

console.log(`server listening on http://${server.hostname}:${server.port}`);
