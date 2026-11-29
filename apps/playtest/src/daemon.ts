import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { phaseOf } from '@repo/game';
import { GameHost } from './host';
import { ACTIVE_RUN_FILE, readActiveRun, type ActiveRun } from './paths';

export interface DaemonConfig {
	run: string;
	runDir: string;
	fresh: boolean;
	mapId: string;
	players: number;
	bots: number;
	seed: string;
	savePath?: string;
}

const config = JSON.parse(process.argv[2] ?? 'null') as DaemonConfig | null;
if (!config?.runDir) {
	console.error('Usage: bun apps/playtest/src/daemon.ts <config json> (started by ./apps/playtest/lab start)');
	process.exit(2);
}

if (config.fresh) rmSync(config.runDir, { recursive: true, force: true });
const host = config.savePath
	? GameHost.resume(JSON.parse(readFileSync(config.savePath, 'utf8')), config.runDir)
	: existsSync(join(config.runDir, 'saves/initial.json'))
		? GameHost.open(config.runDir)
		: GameHost.create({
				mapId: config.mapId,
				seed: config.seed,
				players: config.players,
				bots: config.bots,
				runDir: config.runDir,
			});
host.stepBots();

type Reply = { ok: boolean; text: string; data?: unknown };

function reply(body: Reply, status = body.ok ? 200 : 400): Response {
	return Response.json(body, { status });
}

function health(): Reply {
	const state = host.state;
	const data = {
		run: config!.run,
		mapId: state.mapId,
		seed: state.seed,
		seats: state.players.map(player => `${player.id}${player.isBot ? ' (bot)' : ''}`),
		phase: phaseOf(state).type,
		turn: state.turnNumber,
		toAct: host.playersToAct(),
		steps: host.steps,
		violations: host.failures.length,
	};
	return {
		ok: true,
		text: `${data.run}: ${data.mapId} seed ${data.seed} · seats ${data.seats.join(', ')} · turn ${data.turn} ${data.phase} · to act ${data.toAct.join(', ') || 'nobody'} · ${data.steps} steps · ${data.violations} violations`,
		data,
	};
}

async function body(request: Request): Promise<Record<string, unknown>> {
	const parsed: unknown = await request.json();
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected a JSON object body.');
	return parsed as Record<string, unknown>;
}

function stringField(source: Record<string, unknown> | URLSearchParams, key: string): string {
	const value = source instanceof URLSearchParams ? source.get(key) : source[key];
	if (typeof value !== 'string' || !value) throw new Error(`Missing '${key}'.`);
	return value;
}

function doMove(playerId: string, expr: string, stepBots: boolean): Reply {
	const result = host.execute(playerId, expr);
	if (!result.ok) {
		const lines = host.getStatePacket(playerId, { peek: true }).text.split('\n');
		const start = lines.findIndex(line => line.startsWith('Your legal commands'));
		const hint = start >= 0 ? lines.slice(start) : [`To act: ${host.playersToAct().join(', ') || 'nobody'}.`];
		return { ok: false, text: [`✗ ${result.error}`, ...hint].join('\n') };
	}
	const lines = [`✓ ${playerId}: ${result.expr}`, ...result.events.map(event => `  ${event}`)];
	for (const problem of result.problems) lines.push(`INVARIANT VIOLATION: ${problem}`);
	if (stepBots) {
		const moves = host.stepBots();
		if (moves) lines.push(`Bots made ${moves} moves.`);
	}
	lines.push('', host.getStatePacket(playerId).text);
	return { ok: true, text: lines.join('\n'), data: { command: result.command, problems: result.problems } };
}

function verify(): Reply {
	const report = host.verifyReplay();
	host.writeRun(config!.runDir);
	const lines = [
		`${report.ok ? '✓' : '✗'} replay of ${report.steps} steps: ${report.matches ? 'matches the live game' : 'DOES NOT match the live game'}; save ${report.saveParses ? 'parses' : 'does NOT parse'}; ${report.problems.length} problems`,
		...report.problems.map(problem => `  ${problem}`),
	];
	if (report.error) lines.push(`  replay error: ${report.error}`);
	lines.push(`  wrote ${config!.runDir}/recording.json`);
	return { ok: report.ok, text: lines.join('\n'), data: report };
}

function removeActiveRun(): void {
	if (readActiveRun()?.pid === process.pid && existsSync(ACTIVE_RUN_FILE)) unlinkSync(ACTIVE_RUN_FILE);
}

function shutdown(): never {
	removeActiveRun();
	process.exit(0);
}

const server = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	async fetch(request) {
		const url = new URL(request.url);
		try {
			if (request.method === 'GET') {
				switch (url.pathname) {
					case '/health':
						return reply(health());
					case '/status': {
						const packet = host.getStatePacket(stringField(url.searchParams, 'player'));
						return reply({ ok: true, text: packet.text, data: packet.packet });
					}
					case '/inspect':
						return reply({
							ok: true,
							text: host.inspect(stringField(url.searchParams, 'player'), url.searchParams.get('q') ?? 'board'),
						});
				}
			}
			if (request.method === 'POST') {
				switch (url.pathname) {
					case '/do': {
						const input = await body(request);
						return reply(doMove(stringField(input, 'player'), stringField(input, 'expr'), input.stepBots !== false));
					}
					case '/chat': {
						const input = await body(request);
						const message = host.postChat(stringField(input, 'player'), stringField(input, 'text'));
						return reply({ ok: true, text: `💬 [t${message.turnNumber}] ${message.playerId}: ${message.text}` });
					}
					case '/bots': {
						const moves = host.stepBots();
						return reply({ ok: true, text: `Bots made ${moves} moves. ${health().text}` });
					}
					case '/verify':
						return reply(verify());
					case '/stop':
						setTimeout(shutdown, 20);
						return reply({ ok: true, text: `Stopped ${config!.run} (pid ${process.pid}).` });
				}
			}
			return reply({ ok: false, text: `No route ${request.method} ${url.pathname}.` }, 404);
		} catch (error) {
			return reply({ ok: false, text: `✗ ${(error as Error).message}` });
		}
	},
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const active: ActiveRun = {
	pid: process.pid,
	port: server.port!,
	url: `http://127.0.0.1:${server.port}`,
	run: config.run,
	runDir: config.runDir,
	mapId: host.state.mapId,
	seed: host.state.seed,
	startedAt: new Date().toISOString(),
};
writeFileSync(ACTIVE_RUN_FILE, `${JSON.stringify(active, null, 2)}\n`);
console.log(`playtest daemon ${active.url} (${health().text})`);
