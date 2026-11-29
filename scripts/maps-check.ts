import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	GAME_MAPS,
	PLAYER_COLORS,
	chooseBotCommand,
	createGame,
	createGameSession,
	createRecording,
	findRoutePath,
	formatGameEvent,
	getGameMap,
	isGameOver,
	jsonEqual,
	parseSave,
	recordStep,
	replayRecording,
	toSave,
	validateCommand,
	viewFor,
	violations,
	type GameRecording,
	type GameState,
} from '@repo/game';
import { projectRoomSnapshot, type InternalRoomState } from '../apps/server/src/projection';
import { boardArt } from '../apps/ui/src/lib/maps';
import { atlasPlace } from '../apps/ui/src/lib/maps/atlas';
import { boardLayout } from '../apps/ui/src/lib/game/board/layout';
import { layoutIssues } from '../apps/ui/src/lib/game/board/layout-check';

// Usage: bun run maps:check [map-id ...] [--games=<per player count>]
// Plays seeded all-bot games at every supported player count and checks what a finished map needs: every step keeps
// the conservation invariants, the recording replays to the same result, the save parses back, and every seat's view
// and room snapshot serialize without the seed.
const args = process.argv.slice(2);
const games = Number(args.find(arg => arg.startsWith('--games='))?.slice(8) ?? 25);
const ids = args.filter(arg => !arg.startsWith('--'));
const root = resolve(import.meta.dir, '..');
let failed = false;
// Mechanic events are summarised per game, which is how odd bot play shows up (e.g. tunnels abandoned too often).
const CORE_EVENTS = new Set([
	'game-started',
	'keep-tickets',
	'draw-destination-tickets',
	'draw-face-up',
	'draw-train-deck',
	'claim-route',
	'market-reset',
	'final-round',
	'pass',
	'game-over',
	'note',
]);

function check(ok: boolean, message: string) {
	if (!ok) failed = true;
	console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
}

type Played = { state: GameState; recording: GameRecording; error?: string };

function play(mapId: string, players: number, seed: string): Played {
	const initial = createGame({
		mapId,
		seed,
		players: Array.from({ length: players }, (_, index) => ({
			id: `p${index + 1}`,
			name: `Bot ${index + 1}`,
			color: PLAYER_COLORS[index]!,
			isBot: true,
		})),
	});
	const session = createGameSession({ state: initial });
	let recording = createRecording(initial);
	const done = (error?: string): Played => ({ state: session.state, recording, ...(error ? { error } : {}) });
	for (let step = 0; step < 4000; step++) {
		if (isGameOver(session.state)) return done();
		const cmd = chooseBotCommand(session.state);
		if (!cmd) return done(`bots had no move at step ${step}`);
		const parsed = validateCommand(mapId, cmd.playerId, JSON.parse(JSON.stringify(cmd)));
		if (!jsonEqual(parsed, cmd))
			return done(`server parsing changed ${JSON.stringify(cmd)} into ${JSON.stringify(parsed)}`);
		const before = session.state;
		const result = session.dispatch(cmd);
		if (!result.ok) return done(`bot command ${JSON.stringify(cmd)} failed: ${result.error}`);
		recording = recordStep(recording, cmd, before, session.state);
		const problems = violations(session.state);
		if (problems.length) return done(`step ${step} (${cmd.type}) broke invariants: ${problems.join('; ')}`);
	}
	return done('game did not finish in 4000 commands');
}

function room(game: GameState): InternalRoomState {
	return {
		version: 2,
		code: 'CHECKS',
		revision: 1,
		phase: 'finished',
		hostId: game.players[0]!.id,
		players: game.players.map(player => ({
			id: player.id,
			name: player.name,
			color: player.color,
			ready: true,
			status: 'active',
			joinedAt: '',
		})),
		settings: { mapId: game.mapId, maxPlayers: game.players.length as 2 | 3 | 4 | 5, customSeed: false },
		seed: game.seed,
		game,
		createdAt: '',
		updatedAt: '',
		finishedAt: null,
		finishedReason: 'game-over',
	};
}

for (const mapId of ids.length ? ids : GAME_MAPS.map(map => map.id)) {
	console.log(`\n${mapId}`);
	const map = getGameMap(mapId);
	const art = boardArt(mapId);
	check(existsSync(resolve(root, 'apps/ui/static', art.terrain.slice(1))), `terrain ${art.terrain}`);
	check(existsSync(resolve(root, 'apps/ui/static', art.flag.slice(1))), `flag ${art.flag}`);
	check(Boolean(atlasPlace(mapId)), 'atlas place');
	check(map.info.gimmicks.length > 0 || map.mechanics.length === 0, 'gimmicks describe every special rule');
	const issues = layoutIssues(boardLayout(mapId));
	check(issues.length === 0, `layout (${issues.length} issues; run bun run maps:layout ${mapId})`);
	const unreachable = map.tickets.filter(
		ticket => !map.vertices(ticket.cityA).some(a => map.vertices(ticket.cityB).some(b => reachable(a, b))),
	);
	check(
		unreachable.length === 0,
		`every ticket is connectable${unreachable.length ? `: ${unreachable.map(t => t.id)}` : ''}`,
	);
	// Printed ticket values are almost always the shortest train path, so a bigger gap usually means a transcription slip.
	const suspicious = (map.ticketValues === 'printed' ? [] : map.tickets).flatMap(ticket => {
		const path = findRoutePath(
			map.graph,
			map.vertices(ticket.cityA),
			map.vertices(ticket.cityB),
			route => route.length,
		);
		const gap = path ? ticket.points - path.cost : undefined;
		return gap === undefined || (gap >= 0 && gap <= 3)
			? []
			: [`${ticket.id} is worth ${ticket.points}, shortest path ${path!.cost}`];
	});
	if (suspicious.length)
		console.log(`  warn ticket values to double-check:\n         ${suspicious.join('\n         ')}`);
	console.log(
		`  ${map.tickets.length} tickets (${map.tickets.filter(t => t.long).length} long), ${map.routes.length} routes, ${map.cities.length} cities`,
	);

	for (const players of map.players) {
		const scores: number[] = [];
		const turns: number[] = [];
		const completion: number[] = [];
		const bonuses = new Map<string, number>();
		const mechanicEvents = new Map<string, number>();
		let passes = 0;
		let errors: string[] = [];
		for (let game = 0; game < games; game++) {
			const seed = `${mapId}-${players}-${game}`;
			const { state, recording, error } = play(mapId, players, seed);
			if (error) {
				errors.push(`${seed}: ${error}`);
				continue;
			}
			try {
				const replay = replayRecording(recording);
				if (replay.stepCount !== recording.steps.length || !jsonEqual(replay.state, state)) {
					errors.push(`${seed}: replay diverged`);
				}
			} catch (cause) {
				errors.push(`${seed}: ${String(cause)}`);
			}
			try {
				parseSave(JSON.parse(JSON.stringify(toSave(state))));
			} catch (cause) {
				errors.push(`${seed}: the finished save does not parse: ${String(cause)}`);
			}
			for (const player of state.players) {
				try {
					const view = viewFor(state, player.id);
					const garbled = view.events
						.map(event => formatGameEvent(event, view))
						.find(text => /\[object|undefined|NaN/.test(text));
					if (garbled) errors.push(`${seed}: logbook text "${garbled}"`);
					const snapshot = JSON.stringify(projectRoomSnapshot(room(state), player.id));
					if (snapshot.includes(seed)) errors.push(`${seed}: ${player.id}'s room snapshot shows the seed`);
				} catch (cause) {
					errors.push(`${seed}: projecting ${player.id}'s view threw ${String(cause)}`);
				}
			}
			for (const result of state.finalResults ?? []) {
				scores.push(result.finalScore);
				for (const line of result.bonuses) bonuses.set(line.id, (bonuses.get(line.id) ?? 0) + line.points);
			}
			turns.push(state.turnNumber);
			passes += state.events.filter(event => event.type === 'pass').length;
			for (const event of state.events) {
				if (!CORE_EVENTS.has(event.type)) mechanicEvents.set(event.type, (mechanicEvents.get(event.type) ?? 0) + 1);
			}
			const held = state.players.reduce((sum, player) => sum + player.tickets.length, 0);
			const done = (state.finalResults ?? []).reduce((sum, result) => sum + result.completedTickets, 0);
			completion.push(held ? done / held : 0);
		}
		const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
		check(errors.length === 0, `${players} players: ${games - errors.length}/${games} games finished`);
		for (const error of errors.slice(0, 5)) console.log(`         ${error}`);
		errors = [];
		if (mechanicEvents.size) {
			console.log(
				`         mechanic events per game: ${[...mechanicEvents].map(([type, count]) => `${type} ${(count / games).toFixed(1)}`).join(', ')}`,
			);
		}
		console.log(
			`         mean score ${mean(scores).toFixed(1)}, ${mean(turns).toFixed(0)} turns, ${(mean(completion) * 100).toFixed(0)}% tickets completed, ${passes} passes` +
				(bonuses.size
					? `; bonus points per game: ${[...bonuses].map(([id, points]) => `${id} ${(points / games).toFixed(1)}`).join(', ')}`
					: ''),
		);
	}

	function reachable(from: string, to: string) {
		const seen = new Set([from]);
		const queue = [from];
		while (queue.length) {
			const vertex = queue.pop()!;
			if (vertex === to) return true;
			for (const step of map.graph.get(vertex) ?? []) {
				if (!seen.has(step.city)) {
					seen.add(step.city);
					queue.push(step.city);
				}
			}
		}
		return false;
	}
}

if (failed) process.exitCode = 1;
