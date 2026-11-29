#!/usr/bin/env bun
import { env } from 'node:process';

const port = Number(env.DEV_SIGNAL_PORT);
if (!Number.isInteger(port)) throw new Error('DEV_SIGNAL_PORT is not set');

const wrangler = Bun.spawn(
	[
		'bun',
		'x',
		'wrangler',
		'dev',
		'--ip',
		'127.0.0.1',
		'--port',
		String(port),
		'--inspector-port',
		String(port + 1000),
		'--show-interactive-dev-session=false',
	],
	{ cwd: new URL('..', import.meta.url).pathname, stdio: ['inherit', 'inherit', 'inherit'] },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => wrangler.kill(signal));
process.exit(await wrangler.exited);
