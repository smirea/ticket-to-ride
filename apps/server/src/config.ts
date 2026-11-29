import env from '@repo/shared/env';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
	port: number;
	databasePath: string;
	// Lets a host pick the deck order with `debugSeed`. Never on in production unless asked for.
	enableDebugSeeds: boolean;
	development: boolean;
	uiBuildPath: URL;
}

/** Read once at startup; `@repo/shared/env` throws on import when a required variable is missing. */
export function loadConfig(source?: NodeJS.ProcessEnv): ServerConfig {
	const databasePath =
		(source ? source.ROOM_DATABASE_PATH : env.ROOM_DATABASE_PATH) ||
		fileURLToPath(new URL('../.cache/ticket-to-ride.sqlite', import.meta.url));
	const flag = source ? source.ENABLE_DEBUG_SEEDS : env.ENABLE_DEBUG_SEEDS;
	if (flag !== undefined && flag !== '' && flag !== '0' && flag !== '1') {
		throw new Error(`ENABLE_DEBUG_SEEDS must be 0 or 1, not ${JSON.stringify(flag)}.`);
	}
	const development = (source ?? process.env).NODE_ENV !== 'production';
	return {
		port: env.PORT,
		databasePath,
		enableDebugSeeds: flag === '1' || (development && flag !== '0'),
		development,
		uiBuildPath: new URL('../../ui/build/', import.meta.url),
	};
}
