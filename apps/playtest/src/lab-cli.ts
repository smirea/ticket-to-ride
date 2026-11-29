import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findGameMap, parseSave } from '@repo/game';
import type { DaemonConfig } from './daemon';
import { ACTIVE_RUN_FILE, PLAYTEST_ROOT, REPO_ROOT, isAlive, readActiveRun, runDirOf } from './paths';

const USAGE = `Usage: ./apps/playtest/lab <command>

  start [--map <id>] [--players <n>] [--bots <n>] [--seed <seed>] [--run <name>] [--fresh] [--save <path>]
        Starts the local playtest daemon. Seats are p1..pN; the last --bots seats are bots (default 0).
        An existing run resumes from its recording unless --fresh is given; --save starts from a stored Save.
        Defaults: --map usa --players 2 --run lab, random seed.
  status    Shows the running daemon and its game.
  stop      Stops the daemon and removes ${ACTIVE_RUN_FILE.replace(`${REPO_ROOT}/`, '')}.`;

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

async function call(url: string, init?: RequestInit): Promise<{ ok: boolean; text: string; data?: unknown }> {
	const response = await fetch(url, init);
	return (await response.json()) as { ok: boolean; text: string; data?: unknown };
}

async function stop(quiet = false): Promise<void> {
	const active = readActiveRun();
	if (!active) {
		if (!quiet) console.log('No playtest daemon is running.');
		return;
	}
	if (isAlive(active.pid)) {
		try {
			await call(`${active.url}/stop`, { method: 'POST' });
		} catch {
			process.kill(active.pid, 'SIGTERM');
		}
		const deadline = Date.now() + 5000;
		while (isAlive(active.pid) && Date.now() < deadline) await Bun.sleep(25);
		if (isAlive(active.pid)) process.kill(active.pid, 'SIGKILL');
	}
	if (existsSync(ACTIVE_RUN_FILE)) unlinkSync(ACTIVE_RUN_FILE);
	if (!quiet) console.log(`Stopped run '${active.run}' (pid ${active.pid}).`);
}

function count(value: string | undefined, flag: string, fallback: number): number {
	if (value === undefined) return fallback;
	if (!/^\d+$/.test(value)) fail(`${flag} must be a whole number, got '${value}'.`);
	return Number(value);
}

async function start(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		strict: true,
		options: {
			map: { type: 'string' },
			players: { type: 'string' },
			bots: { type: 'string' },
			seed: { type: 'string' },
			run: { type: 'string', default: 'lab' },
			save: { type: 'string' },
			fresh: { type: 'boolean', default: false },
		},
	});
	const runDir = runDirOf(values.run!);
	const mapId = values.map ?? 'usa';
	const map = findGameMap(mapId) ?? fail(`Unknown map '${mapId}'.`);
	const players = count(values.players, '--players', 2);
	const bots = count(values.bots, '--bots', 0);
	if (!map.players.includes(players)) fail(`${map.name} supports ${map.players.join(', ')} players, not ${players}.`);
	if (bots > players) fail(`--bots must be at most --players (${players}).`);
	const savePath = values.save ? resolve(values.save) : undefined;
	if (savePath) parseSave(JSON.parse(readFileSync(savePath, 'utf8')));

	const latest = join(runDir, 'saves/latest.json');
	const resuming = !values.fresh && !savePath && existsSync(latest);
	if (resuming) {
		const saved = (JSON.parse(readFileSync(latest, 'utf8')) as { state: { mapId: string; players: unknown[] } }).state;
		if (
			(values.map && values.map !== saved.mapId) ||
			(values.players && Number(values.players) !== saved.players.length)
		) {
			fail(
				`Run '${values.run}' holds a ${saved.players.length}-player ${saved.mapId} game. Pass --fresh to replace it or --run <name> for another run.`,
			);
		}
	}

	await stop(true);
	mkdirSync(runDir, { recursive: true });
	const config: DaemonConfig = {
		run: values.run!,
		runDir,
		fresh: values.fresh!,
		mapId,
		players,
		bots,
		seed: values.seed ?? crypto.randomUUID().slice(0, 8),
		...(savePath ? { savePath } : {}),
	};
	const logPath = join(runDir, 'daemon.log');
	const out = openSync(logPath, 'a');
	const child = spawn('bun', ['run', join(PLAYTEST_ROOT, 'src/daemon.ts'), JSON.stringify(config)], {
		cwd: REPO_ROOT,
		detached: true,
		stdio: ['ignore', out, out],
	});
	child.unref();

	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const active = readActiveRun();
		if (active && active.pid === child.pid) {
			const health = await call(`${active.url}/health`);
			console.log(`${resuming ? 'Resumed' : 'Started'} ${active.url} (pid ${active.pid})`);
			console.log(health.text);
			console.log(`Next: ./apps/playtest/play --as p1 status`);
			return;
		}
		if (child.exitCode !== null || (child.pid !== undefined && !isAlive(child.pid))) break;
		await Bun.sleep(50);
	}
	const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').slice(-20).join('\n') : '';
	fail(`The playtest daemon did not start. Last lines of ${logPath}:\n${log}`);
}

async function status(): Promise<void> {
	const active = readActiveRun();
	if (!active) fail('No playtest daemon is running. Start one with ./apps/playtest/lab start.');
	if (!isAlive(active.pid))
		fail(`The daemon for '${active.run}' (pid ${active.pid}) is gone; run ./apps/playtest/lab stop.`);
	const health = await call(`${active.url}/health`);
	console.log(
		`${active.url} (pid ${active.pid}, started ${active.startedAt}, ${active.runDir.replace(`${REPO_ROOT}/`, '')})`,
	);
	console.log(health.text);
}

const [command, ...rest] = process.argv.slice(2);
try {
	switch (command) {
		case 'start':
			await start(rest);
			break;
		case 'status':
			await status();
			break;
		case 'stop':
			await stop();
			break;
		case undefined:
		case '-h':
		case '--help':
			console.log(USAGE);
			break;
		default:
			fail(`Unknown lab command '${command}'.\n\n${USAGE}`);
	}
} catch (error) {
	fail(`lab: ${(error as Error).message}`);
}
