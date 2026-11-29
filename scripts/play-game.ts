#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { GAME_MAPS, findGameMap, parseSave, type Save } from '@repo/game';
import { runDirOf } from '../apps/playtest/src/paths';
import { formatSummaryTable, playGame, type RunSummary } from '../apps/playtest/src/runner';

const USAGE = `Usage: ./scripts/play-game.ts --map <id|all> [options]

Plays full in-process games through the playtest GameHost: seat p1 plays through compact command expressions,
the rest are bots. Every step is checked with violations(), and every game is replayed from its recording.

Options:
  --map <id|all>     ${GAME_MAPS.map(map => map.id).join(', ')}, or all (default: usa)
  --players <n>      seats, 2-5 depending on the map (default: 2)
  --bots <n>         bot seats, filled from the last seat (default: players - 1)
  --seed <seed>      game seed (default: random, printed in the summary)
  --save <path>      continue a stored Save JSON instead of dealing a new game
  --run <name>       write saves, recording, actions and chat to apps/playtest/runs/<name>/<map>
  --verbose          print every move
  -h, --help         show this help

Exits non-zero on invalid arguments, any invariant violation, an unfinished game or a replay mismatch.`;

function fail(message: string): never {
	console.error(`${message}\n\n${USAGE}`);
	process.exit(2);
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
	if (value === undefined) return undefined;
	if (!/^\d+$/.test(value)) fail(`${flag} must be a whole number, got '${value}'.`);
	return Number(value);
}

let parsed: ReturnType<typeof parse>;
function parse() {
	return parseArgs({
		args: process.argv.slice(2),
		strict: true,
		allowPositionals: false,
		options: {
			map: { type: 'string' },
			players: { type: 'string' },
			bots: { type: 'string' },
			seed: { type: 'string' },
			save: { type: 'string' },
			run: { type: 'string' },
			verbose: { type: 'boolean', default: false },
			help: { type: 'boolean', short: 'h', default: false },
		},
	});
}
try {
	parsed = parse();
} catch (error) {
	fail((error as Error).message);
}
const { values } = parsed;
if (values.help) {
	console.log(USAGE);
	process.exit(0);
}

const players = positiveInt(values.players, '--players');
const bots = positiveInt(values.bots, '--bots');
if (values.run) runDirOf(values.run);

let save: Save | undefined;
if (values.save) {
	if (values.map || values.players || values.bots)
		fail('--save continues a stored game; drop --map, --players and --bots.');
	const path = resolve(values.save);
	if (!existsSync(path)) fail(`No save at ${path}.`);
	try {
		save = parseSave(JSON.parse(readFileSync(path, 'utf8')));
	} catch (error) {
		fail(`${path}: ${(error as Error).message}`);
	}
}
// Seeds the deal of a new game and the scripted seat's choices; a stored game keeps its own seed by default.
const seed = values.seed ?? save?.state.seed ?? crypto.randomUUID().slice(0, 8);

const mapArg = values.map ?? 'usa';
if (mapArg !== 'all' && !findGameMap(mapArg)) fail(`Unknown map '${mapArg}'.`);
const seats = players ?? 2;
if (seats < 2 || seats > 5) fail(`--players must be 2 to 5, got ${seats}.`);
if (bots !== undefined && bots > seats) fail(`--bots must be at most --players (${seats}).`);

const maps = save !== undefined ? [undefined] : mapArg === 'all' ? GAME_MAPS : [findGameMap(mapArg)!];
const skipped = maps.filter(map => map && !map.players.includes(seats)).map(map => map!.id);
if (mapArg !== 'all' && skipped.length) fail(`${mapArg} supports ${findGameMap(mapArg)!.players.join(', ')} players.`);

const summaries: RunSummary[] = [];
for (const map of maps) {
	if (map && skipped.includes(map.id)) continue;
	const summary = playGame({
		mapId: map?.id,
		players: seats,
		bots,
		seed,
		save,
		runDir: values.run ? join(runDirOf(values.run), map?.id ?? 'resumed') : undefined,
		log: values.verbose ? line => console.log(`[${map?.id ?? 'save'}] ${line}`) : undefined,
	});
	summaries.push(summary);
	for (const problem of summary.problems) console.error(`✗ ${summary.mapId}: ${problem}`);
}

console.log(formatSummaryTable(summaries));
console.log(`seed ${seed}${skipped.length ? ` · skipped ${skipped.join(', ')} (no ${seats}-player game)` : ''}`);
if (values.run) console.log(`wrote apps/playtest/runs/${values.run}/`);
const failed = summaries.filter(summary => summary.problems.length > 0 || !summary.replayOk);
if (failed.length) {
	console.error(`${failed.length} of ${summaries.length} games failed.`);
	process.exit(1);
}
