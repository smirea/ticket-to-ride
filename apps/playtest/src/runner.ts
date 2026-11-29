import {
	createRng,
	jsonEqual,
	nextFloat,
	nextInt,
	optionsFor,
	type MapId,
	type OptionItem,
	type PlayerId,
	type RngState,
} from '@repo/game';
import { formatCommandExpr } from './commands';
import { GameHost } from './host';

export interface RunOptions {
	mapId?: MapId;
	players?: number;
	// Bot seats, filled from the last seat; the others are scripted seats that play through command expressions.
	bots?: number;
	seed: string;
	// A stored Save to continue instead of a new game; its seats keep their bot flags.
	save?: unknown;
	runDir?: string;
	log?: (line: string) => void;
	maxSteps?: number;
}

export interface RunSummary {
	mapId: MapId;
	players: number;
	bots: number;
	seed: string;
	steps: number;
	turns: number;
	winners: PlayerId[];
	scores: { playerId: PlayerId; score: number }[];
	violations: number;
	replayOk: boolean;
	problems: string[];
	ms: number;
}

const pick = <T>(rng: RngState, items: readonly T[]): T => items[nextInt(rng, items.length)]!;

/**
 * A scripted seat's move: claim when it can, otherwise draw, now and then trying a mechanic move or new tickets so
 * every command family gets played. Seeded, so a run replays exactly.
 */
export function scriptedChoice(options: readonly OptionItem[], rng: RngState): OptionItem | undefined {
	const of = (category: OptionItem['category']) => options.filter(option => option.category === category);
	const keeps = options.filter(
		option => option.command.type === 'keep-tickets' || option.command.type === 'keep-opening-tickets',
	);
	if (keeps.length) return pick(rng, keeps);
	const mechanic = of('mechanic');
	const claims = of('claim');
	const draws = of('draw');
	const drawTickets = options.filter(option => option.command.type === 'draw-destination-tickets');
	if (mechanic.length && (nextFloat(rng) < 0.15 || (!claims.length && !draws.length))) return pick(rng, mechanic);
	if (claims.length) return pick(rng, claims);
	if (drawTickets.length && nextFloat(rng) < 0.05) return drawTickets[0];
	if (draws.length) return pick(rng, draws);
	return drawTickets[0] ?? options[0];
}

/** Plays one game to the end through `GameHost`, checking every step and the replay. */
export function playGame(options: RunOptions): RunSummary {
	const started = performance.now();
	const log = options.log ?? (() => {});
	const host =
		options.save !== undefined
			? GameHost.resume(options.save)
			: GameHost.create({
					mapId: options.mapId ?? 'usa',
					seed: options.seed,
					players: options.players ?? 2,
					bots: options.bots ?? (options.players ?? 2) - 1,
				});
	const rng = createRng(`${options.seed}:script`);
	const problems: string[] = [];
	const maxSteps = options.maxSteps ?? 5000;
	const name = (playerId: PlayerId) => `${playerId}${host.isBot(playerId) ? ' [bot]' : ''}`;

	while (!host.isOver()) {
		if (host.steps >= maxSteps) {
			problems.push(`The game did not finish within ${maxSteps} steps.`);
			break;
		}
		const turn = host.state.turnNumber;
		const bot = host.stepBot();
		if (bot?.ok) {
			log(
				`t${turn} ${name(bot.command.playerId)}: ${bot.expr}${bot.events.length ? `  — ${bot.events.join(' ')}` : ''}`,
			);
			continue;
		}
		const playerId = host.playersToAct().find(id => !host.isBot(id));
		if (!playerId) {
			problems.push(`Nobody can move at step ${host.steps}.`);
			break;
		}
		const choice = scriptedChoice(optionsFor(host.state, playerId), rng);
		if (!choice) {
			problems.push(`${playerId} has no legal command at step ${host.steps}.`);
			break;
		}
		const expr = formatCommandExpr(choice.command);
		const result = host.execute(playerId, expr);
		if (!result.ok) {
			problems.push(`${playerId}: '${expr}' was rejected: ${result.error}`);
			break;
		}
		if (!jsonEqual(result.command, choice.command)) {
			problems.push(`'${expr}' parsed to ${JSON.stringify(result.command)}, not ${JSON.stringify(choice.command)}`);
		}
		log(`t${turn} ${name(playerId)}: ${expr}${result.events.length ? `  — ${result.events.join(' ')}` : ''}`);
	}

	const replay = host.verifyReplay();
	problems.push(...replay.problems);
	if (replay.error) problems.push(`Replay failed: ${replay.error}`);
	else if (!replay.matches) problems.push('The replay did not reach the same final state.');
	if (options.runDir) host.writeRun(options.runDir);

	const state = host.state;
	const results = state.finalResults ?? [];
	return {
		mapId: state.mapId,
		players: state.players.length,
		bots: state.players.filter(player => player.isBot).length,
		seed: state.seed,
		steps: host.steps,
		turns: state.turnNumber,
		winners: results.filter(result => result.rank === 1).map(result => result.playerId),
		scores: state.players.map(player => ({ playerId: player.id, score: player.score })),
		violations: host.failures.length,
		replayOk: replay.ok,
		problems,
		ms: Math.round(performance.now() - started),
	};
}

export function formatSummaryTable(summaries: readonly RunSummary[]): string {
	const header = ['map', 'seats', 'steps', 'turns', 'winner', 'scores', 'violations', 'replay', 'ms'];
	const rows = summaries.map(summary => [
		summary.mapId,
		`${summary.players} (${summary.bots} bots)`,
		String(summary.steps),
		String(summary.turns),
		summary.winners.join(', ') || '-',
		summary.scores.map(entry => `${entry.playerId}:${entry.score}`).join(' '),
		String(summary.violations),
		summary.replayOk ? 'ok' : 'FAIL',
		String(summary.ms),
	]);
	const widths = header.map((title, column) => Math.max(title.length, ...rows.map(row => row[column]!.length)));
	const line = (cells: string[]) =>
		cells
			.map((cell, column) => cell.padEnd(widths[column]!))
			.join('  ')
			.trimEnd();
	return [line(header), line(widths.map(width => '-'.repeat(width))), ...rows.map(line)].join('\n');
}
