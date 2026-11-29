import { createRequestHandler } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const server = Bun.serve({
	development: config.development,
	port: config.port,
	fetch: createRequestHandler({ uiBuildPath: config.uiBuildPath }),
});

console.log(`server listening on http://${server.hostname}:${server.port}`);
