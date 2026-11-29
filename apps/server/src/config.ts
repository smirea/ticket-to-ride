import env from '@repo/shared/env';

export interface ServerConfig {
	port: number;
	development: boolean;
	uiBuildPath: URL;
}

/** Read once at startup; `@repo/shared/env` throws on import when a required variable is missing. */
export function loadConfig(): ServerConfig {
	return {
		port: env.PORT,
		development: process.env.NODE_ENV !== 'production',
		uiBuildPath: new URL('../../ui/build/', import.meta.url),
	};
}
