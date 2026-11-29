import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	PLAYER_COLORS,
	chooseBotCommand,
	createGame,
	createGameSession,
	createRecording,
	formatGameEvent,
	isGameOver,
	jsonEqual,
	optionsFor,
	parseSave,
	playerById,
	projectEvent,
	recordStep,
	replayRecording,
	toSave,
	validateCommand,
	viewFor,
	violations,
	type Command,
	type GameRecording,
	type GameSession,
	type GameState,
	type MapId,
	type PlayerId,
	type PlayerView,
	type RecordedStep,
	type Save,
} from '@repo/game';
import { formatCommandExpr, parseCommandExpr } from './commands';
import {
	buildStatePacket,
	formatStatePacket,
	renderBoard,
	renderLog,
	renderRoutes,
	type ChatMessage,
	type StatePacket,
} from './serialize';

export interface SeatSpec {
	id: PlayerId;
	name?: string;
	bot: boolean;
}

export interface NewGameOptions {
	mapId: MapId;
	seed: string;
	// Seats p1..pN; the last `bots` seats are bots. Ignored when `seats` is given.
	players?: number;
	bots?: number;
	seats?: SeatSpec[];
	// Where the save, the recording and the chat are written after every step.
	runDir?: string;
}

export interface InvariantFailure {
	step: number;
	playerId: PlayerId;
	expr: string;
	problems: string[];
}

export type ExecuteResult =
	| { ok: true; command: Command; expr: string; events: string[]; problems: string[] }
	| { ok: false; error: string };

export interface ReplayReport {
	ok: boolean;
	steps: number;
	matches: boolean;
	saveParses: boolean;
	problems: string[];
	error?: string;
}

type ActionLine = RecordedStep & { expr: string };

export function defaultSeats(players: number, bots = 0): SeatSpec[] {
	if (!Number.isInteger(players) || players < 1) throw new Error(`players must be a positive integer, got ${players}.`);
	if (!Number.isInteger(bots) || bots < 0 || bots > players) {
		throw new Error(`bots must be an integer from 0 to ${players}, got ${bots}.`);
	}
	return Array.from({ length: players }, (_, index) => {
		const bot = index >= players - bots;
		return { id: `p${index + 1}`, name: `${bot ? 'Bot' : 'Player'} ${index + 1}`, bot };
	});
}

function readJsonLines<T>(path: string): T[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter(line => line.trim())
		.map(line => JSON.parse(line) as T);
}

/**
 * One live game driven in memory through `@repo/game`. Every step is checked with `violations()`, appended to a
 * `GameRecording` and, with a run directory, persisted so the game survives a restart.
 */
export class GameHost {
	private session: GameSession;
	private recordingValue: GameRecording;
	private readonly exprs: string[] = [];
	private readonly eventCursors = new Map<PlayerId, number>();
	private readonly chatCursors = new Map<PlayerId, number>();
	private readonly chatLog: ChatMessage[] = [];
	readonly failures: InvariantFailure[] = [];

	private constructor(
		initial: GameState,
		private readonly runDir: string | undefined,
		private readonly firstUnreadEvent: number,
	) {
		this.session = createGameSession({ state: initial });
		this.recordingValue = createRecording(initial);
	}

	static create(options: NewGameOptions): GameHost {
		const seats = options.seats ?? defaultSeats(options.players ?? 2, options.bots ?? 0);
		if (seats.length > PLAYER_COLORS.length) throw new Error(`At most ${PLAYER_COLORS.length} players can sit down.`);
		const state = createGame({
			mapId: options.mapId,
			seed: options.seed,
			players: seats.map((seat, index) => ({
				id: seat.id,
				name: seat.name ?? seat.id,
				color: PLAYER_COLORS[index]!,
				isBot: seat.bot,
			})),
		});
		const host = new GameHost(state, options.runDir, 0);
		host.initRunDir();
		return host;
	}

	/** Continues from a stored `Save`; the recording starts at that save. */
	static resume(raw: unknown, runDir?: string): GameHost {
		const { state } = parseSave(raw);
		const host = new GameHost(state, runDir, state.events.length);
		host.initRunDir();
		return host;
	}

	/** Reopens a run directory by replaying its recording, which must reproduce its latest save exactly. */
	static open(runDir: string): GameHost {
		const initialPath = join(runDir, 'saves/initial.json');
		const latestPath = join(runDir, 'saves/latest.json');
		if (!existsSync(initialPath) || !existsSync(latestPath)) throw new Error(`${runDir} holds no game.`);
		const initial = parseSave(JSON.parse(readFileSync(initialPath, 'utf8'))).state;
		const latest = parseSave(JSON.parse(readFileSync(latestPath, 'utf8'))).state;
		const host = new GameHost(initial, runDir, latest.events.length);
		for (const line of readJsonLines<ActionLine>(join(runDir, 'actions.jsonl'))) {
			const result = host.apply(line.command.playerId, line.command, line.expr, false);
			if (!result.ok) throw new Error(`${runDir}: recorded step ${line.index} no longer applies: ${result.error}`);
		}
		if (!jsonEqual(host.state, latest))
			throw new Error(`${runDir}: replaying actions.jsonl does not reach saves/latest.json.`);
		host.chatLog.push(...readJsonLines<ChatMessage>(join(runDir, 'chat.jsonl')));
		for (const seat of host.state.players) host.chatCursors.set(seat.id, host.chatLog.length);
		return host;
	}

	get state(): GameState {
		return this.session.state;
	}

	get recording(): GameRecording {
		return this.recordingValue;
	}

	get steps(): number {
		return this.recordingValue.steps.length;
	}

	get chat(): readonly ChatMessage[] {
		return this.chatLog;
	}

	isOver(): boolean {
		return isGameOver(this.state);
	}

	isBot(playerId: PlayerId): boolean {
		return playerById(this.state, playerId)?.isBot ?? false;
	}

	/** Seats whose command the game is waiting for. */
	playersToAct(): PlayerId[] {
		const top = this.state.stack.at(-1);
		if (!top || top.t === 'game-over') return [];
		if (top.t === 'wait-opening-tickets') {
			return this.state.players.filter(player => this.state.openingTicketOffers[player.id]).map(player => player.id);
		}
		return [this.state.players[this.state.currentPlayerIndex]!.id];
	}

	save(): Save {
		return toSave(this.state);
	}

	view(playerId: PlayerId): PlayerView {
		this.requireSeat(playerId);
		return viewFor(this.state, playerId);
	}

	/** The viewer's packet; reading it marks its events and chat as seen unless `peek` is set. */
	getStatePacket(playerId: PlayerId, options: { peek?: boolean } = {}): { packet: StatePacket; text: string } {
		const view = this.view(playerId);
		const eventCursor = this.eventCursors.get(playerId) ?? this.firstUnreadEvent;
		const chatCursor = this.chatCursors.get(playerId) ?? 0;
		const unreadChat = this.chatLog.slice(chatCursor).filter(message => message.playerId !== playerId);
		const packet = buildStatePacket(
			view,
			this.isOver() ? [] : optionsFor(this.state, playerId),
			view.events.slice(eventCursor),
			unreadChat,
		);
		if (!options.peek) {
			this.eventCursors.set(playerId, view.events.length);
			this.chatCursors.set(playerId, this.chatLog.length);
		}
		return { packet, text: formatStatePacket(packet) };
	}

	/** Runs a compact expression or a raw command for `playerId`, who is always the actor. */
	execute(playerId: PlayerId, input: string | Command): ExecuteResult {
		if (!playerById(this.state, playerId)) return { ok: false, error: `Unknown player '${playerId}'.` };
		let command: Command;
		if (typeof input === 'string') {
			const parsed = parseCommandExpr(this.state, playerId, input);
			if (!parsed.ok) return parsed;
			command = parsed.command;
		} else {
			try {
				command = validateCommand(this.state.mapId, playerId, input);
			} catch (error) {
				return { ok: false, error: (error as Error).message };
			}
		}
		return this.apply(playerId, command, typeof input === 'string' ? input.trim() : formatCommandExpr(command), true);
	}

	/** Plays one bot move; undefined when no bot is to move. */
	stepBot(): ExecuteResult | undefined {
		const command = chooseBotCommand(this.state);
		if (!command) return undefined;
		const result = this.apply(command.playerId, command, formatCommandExpr(command), true);
		if (!result.ok) throw new Error(`Bot ${command.playerId} chose a rejected move: ${result.error}`);
		return result;
	}

	/** Lets bot seats act until a person must move, the game ends, or `maxSteps` bot moves were made. */
	stepBots(maxSteps = 2000): number {
		let steps = 0;
		while (steps < maxSteps && this.stepBot()) steps += 1;
		return steps;
	}

	postChat(playerId: PlayerId, text: string): ChatMessage {
		this.requireSeat(playerId);
		const trimmed = text.trim();
		if (!trimmed) throw new Error('A chat message needs text.');
		const message: ChatMessage = {
			seq: this.chatLog.length + 1,
			playerId,
			text: trimmed.slice(0, 2000),
			turnNumber: this.state.turnNumber,
		};
		this.chatLog.push(message);
		if (this.runDir) appendFileSync(join(this.runDir, 'chat.jsonl'), `${JSON.stringify(message)}\n`);
		return message;
	}

	/** `board`, `routes [open|claimed|mine|<player>|<text>]` or `log [count]`, as `playerId` may see them. */
	inspect(playerId: PlayerId, query: string): string {
		const view = this.view(playerId);
		const [topic, ...rest] = query.trim().split(/\s+/);
		switch (topic) {
			case 'board':
				return renderBoard(view);
			case 'routes':
				return renderRoutes(view, rest.join(' ') || undefined);
			case 'log': {
				const count = rest[0] ? Number(rest[0]) : 30;
				if (!Number.isInteger(count) || count < 1) throw new Error(`log needs a positive count, got '${rest[0]}'.`);
				return renderLog(view, count);
			}
			default:
				throw new Error(`Unknown inspect topic '${query}'. Use board, routes [filter] or log [count].`);
		}
	}

	/** Replays the recording from its initial save and checks it reaches this exact state with no violations. */
	verifyReplay(): ReplayReport {
		const problems = this.failures.map(
			failure => `step ${failure.step} (${failure.playerId}: ${failure.expr}): ${failure.problems.join('; ')}`,
		);
		try {
			const replayed = replayRecording(this.recordingValue);
			const matches = jsonEqual(replayed.state, this.state);
			problems.push(...violations(replayed.state));
			let saveParses = true;
			try {
				parseSave(JSON.parse(JSON.stringify(toSave(replayed.state))));
			} catch (error) {
				saveParses = false;
				problems.push((error as Error).message);
			}
			return {
				ok: matches && saveParses && problems.length === 0,
				steps: replayed.stepCount,
				matches,
				saveParses,
				problems,
			};
		} catch (error) {
			return { ok: false, steps: 0, matches: false, saveParses: false, problems, error: (error as Error).message };
		}
	}

	/** Writes the initial and latest saves, the recording, the actions and the chat to `dir`. */
	writeRun(dir: string, options: { recording?: boolean } = {}): void {
		mkdirSync(join(dir, 'saves'), { recursive: true });
		writeFileSync(join(dir, 'saves/initial.json'), JSON.stringify(this.recordingValue.initial));
		writeFileSync(join(dir, 'saves/latest.json'), JSON.stringify(this.save()));
		if (options.recording ?? true) writeFileSync(join(dir, 'recording.json'), JSON.stringify(this.recordingValue));
		writeFileSync(join(dir, 'actions.jsonl'), this.actionLines().join(''));
		writeFileSync(join(dir, 'chat.jsonl'), this.chatLog.map(message => `${JSON.stringify(message)}\n`).join(''));
	}

	private actionLines(): string[] {
		return this.recordingValue.steps.map((step, index) => `${JSON.stringify({ ...step, expr: this.exprs[index] })}\n`);
	}

	private initRunDir(): void {
		// recording.json is written on demand; actions.jsonl is the live recording.
		if (this.runDir) this.writeRun(this.runDir, { recording: false });
	}

	private requireSeat(playerId: PlayerId): void {
		if (!playerById(this.state, playerId)) {
			throw new Error(
				`Unknown player '${playerId}'. Seats: ${this.state.players.map(player => player.id).join(', ')}.`,
			);
		}
	}

	private apply(playerId: PlayerId, command: Command, expr: string, persist: boolean): ExecuteResult {
		const before = this.state;
		const result = this.session.dispatch(command);
		if (!result.ok) return { ok: false, error: result.error };
		this.recordingValue = recordStep(this.recordingValue, command, before, result.state);
		this.exprs.push(expr);
		const step = this.recordingValue.steps.length - 1;
		const problems = violations(result.state);
		if (problems.length) this.failures.push({ step, playerId, expr, problems });
		if (persist && this.runDir) {
			writeFileSync(join(this.runDir, 'saves/latest.json'), JSON.stringify(this.save()));
			appendFileSync(join(this.runDir, 'actions.jsonl'), this.actionLines().at(-1)!);
		}
		return {
			ok: true,
			command,
			expr,
			events: result.events.map(event => {
				const projected = projectEvent(result.state, event, playerId);
				const text = formatGameEvent(projected, result.state);
				return 'turnNumber' in projected ? `t${projected.turnNumber} ${text}` : text;
			}),
			problems,
		};
	}
}
