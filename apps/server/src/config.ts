import env from '@repo/shared/env';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
	port: number;
	databasePath: string;
	development: boolean;
	uiBuildPath: URL;
}

/** Read once at startup; `@repo/shared/env` throws on import when a required variable is missing. */
export function loadConfig(): ServerConfig {
	return {
		port: env.PORT,
		databasePath: fileURLToPath(new URL('../.cache/games.sqlite', import.meta.url)),
		development: process.env.NODE_ENV !== 'production',
		uiBuildPath: new URL('../../ui/build/', import.meta.url),
	};
}
