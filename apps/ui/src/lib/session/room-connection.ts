import { projectCuesForViewer, type AnimationCue, type PlayerId } from '@repo/game';
import type { RoomMsg, RoomSnapshot } from '@repo/shared/protocol';
import {
	applyRoomCommand,
	projectRoomSnapshot,
	RoomError,
	type Room,
	type RoomChange,
	type RoomCommand,
	type RoomEnv,
} from '@repo/shared/room';
import { parseRoomMsg } from '@repo/shared/schemas';
import { joinRoom, type PeerId, type RoomSession, type Transport } from '@stefan.inc/game-networking';
import { RoomApiError } from './errors';

export type RoomStatus = 'connecting' | 'live' | 'retrying' | 'closed';

export interface RoomListener {
	// The room after each change as this player may see it, with the cues that animate it.
	update: (room: RoomSnapshot, cues: readonly AnimationCue[]) => void;
	status: (status: RoomStatus) => void;
	// This player is no longer at the table: removed from it, or playing in another tab.
	refused: (error: RoomApiError) => void;
}

export interface RoomConnectionOptions {
	code: string;
	playerId: PlayerId;
	name: string;
	transport: Transport;
	// Whether this browser may open the table when nobody is at it: yes for the player who made the room and for one
	// returning to a seat, no for a code someone typed.
	create: boolean;
	resume?: { state: Room; version: number };
	env: RoomEnv;
	// Called with the room to keep for a reload, each time it changes.
	keep: (kept: { state: Room; version: number }) => void;
	// Called with every room state this browser holds, for reporting finished games through an outbox.
	report?: (room: Room) => void;
}

const ANSWER_TIMEOUT_MS = 10_000;
const ARRIVAL_TIMEOUT_MS = 20_000;
// How long a player's browser may be gone from a lobby before the table goes on without them.
const LOBBY_ABSENCE_MS = 30_000;

/**
 * One browser's seat at a table. The table has no server: whichever browser hosts it applies every player's
 * commands with `applyRoomCommand`, and the networking mirrors the room to the rest. When the host leaves, another
 * browser carries on from the room it held, so any of them may come to host.
 */
export class RoomConnection {
	readonly code: string;
	readonly playerId: PlayerId;
	private readonly session: RoomSession<RoomMsg, null, Room>;
	private readonly env: RoomEnv;
	private readonly keep: RoomConnectionOptions['keep'];
	private readonly listeners = new Set<RoomListener>();
	private readonly answers = new Map<string, { resolve: () => void; reject: (error: RoomApiError) => void }>();
	// Cues arrive just ahead of the room they animate, keyed by its revision.
	private readonly cues = new Map<number, AnimationCue[]>();
	private arrivals: { resolve: (room: Room) => void; reject: (error: RoomApiError) => void }[] = [];
	private seated = false;
	private refusal: RoomApiError | null = null;
	// When each lobby player this browser hosts for was first found gone.
	private readonly absentSince = new Map<PlayerId, number>();
	private readonly absenceTimer: ReturnType<typeof setInterval>;

	constructor(options: RoomConnectionOptions) {
		this.code = options.code;
		this.playerId = options.playerId;
		this.env = options.env;
		this.keep = options.keep;
		this.session = joinRoom<RoomMsg, null, Room>({
			selfId: options.playerId as string as PeerId,
			name: options.name,
			transport: options.transport,
			room: options.code,
			create: options.create,
			parseMsg: parseRoomMsg,
			parsePresence: () => null,
			parseState: raw => parseRoom(raw, options.code),
			...(options.report ? { report: options.report } : {}),
			...(options.resume ? { resume: options.resume } : {}),
		});
		this.seated = this.isSeated(this.session.state);

		this.session.on('state', room => this.show(room, this.cues.get(room.revision) ?? []));
		this.session.on('message', (msg, from) => this.receive(msg, from as string as PlayerId));
		this.session.on('status', status => {
			// A request that was on its way when the link went will not be answered over it.
			if (status !== 'connected') this.failAnswers(new RoomApiError('Reconnecting to the table. Try again.', 0));
			this.announce();
		});
		this.session.on('peers', () => this.pruneLobby());
		this.absenceTimer = setInterval(() => this.pruneLobby(), 5_000);
		this.session.on('role', () => {
			// Whoever was asked did not answer before the table changed hands; the move can be sent again.
			this.failAnswers(new RoomApiError('The table changed hands. Try again.', 0));
			this.announce();
		});
		this.session.on('error', error => {
			if (error.code === 'no-host') return this.failArrivals(new RoomApiError('Room not found.', 404));
			if (!error.fatal) return console.warn(`[room] ${error.code}: ${error.message}`, error.cause ?? '');
			this.refuse(
				new RoomApiError(
					error.code === 'replaced' ? 'This table is open in another tab of yours.' : error.message,
					409,
				),
			);
		});
	}

	get room(): Room | undefined {
		return this.session.state;
	}

	get hosting(): boolean {
		return this.session.role === 'host';
	}

	get status(): RoomStatus {
		const status = this.session.status;
		if (status === 'closed') return 'closed';
		if (status === 'connected') return this.room ? 'live' : 'connecting';
		return status === 'reconnecting' ? 'retrying' : 'connecting';
	}

	snapshot(): RoomSnapshot | null {
		return this.room ? projectRoomSnapshot(this.room, this.playerId) : null;
	}

	/** The room once this browser holds it. A code nobody is at is refused with 404. */
	arrive(): Promise<Room> {
		if (this.refusal) return Promise.reject(this.refusal);
		if (this.room) return Promise.resolve(this.room);
		return new Promise((resolve, reject) => {
			const arrival = { resolve, reject };
			this.arrivals.push(arrival);
			setTimeout(() => {
				if (!this.arrivals.includes(arrival)) return;
				this.arrivals = this.arrivals.filter(item => item !== arrival);
				reject(new RoomApiError('Could not reach the table.', 0));
			}, ARRIVAL_TIMEOUT_MS);
		});
	}

	/** Resolves once this browser hosts an empty table, for the player who makes a room. False when someone is there. */
	async founds(): Promise<boolean> {
		for (let waited = 0; waited < ARRIVAL_TIMEOUT_MS; waited += 50) {
			if (this.room || (this.session.status === 'connected' && !this.hosting)) return false;
			if (this.hosting && this.session.status === 'connected') return true;
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		throw new RoomApiError('Could not reach the table.', 0);
	}

	/** Puts a new room on the table this browser hosts. */
	open(make: (env: RoomEnv) => Room): RoomSnapshot {
		try {
			this.commit({ room: make(this.env), cues: [] });
		} catch (error) {
			if (error instanceof RoomError) throw new RoomApiError(error.message, error.status);
			throw error;
		}
		return this.snapshot()!;
	}

	/** Asks the table for `command` and answers with the room that follows it. */
	async request(command: RoomCommand): Promise<RoomSnapshot> {
		if (this.refusal) throw this.refusal;
		if (this.hosting) {
			this.commit(this.apply(this.playerId, command));
			return this.snapshot()!;
		}
		const id = crypto.randomUUID();
		const answered = new Promise<void>((resolve, reject) => {
			this.answers.set(id, { resolve, reject });
			setTimeout(() => {
				if (this.answers.delete(id)) reject(new RoomApiError('The table did not answer. Try again.', 0));
			}, ANSWER_TIMEOUT_MS);
		});
		if (!this.session.send({ t: 'request', id, command })) {
			this.answers.delete(id);
			throw new RoomApiError('Reconnecting to the table. Try again in a moment.', 0);
		}
		// The room a request leaves is sent ahead of its answer, so it is the one held by now.
		await answered;
		return this.snapshot()!;
	}

	subscribe(listener: RoomListener): () => void {
		this.listeners.add(listener);
		listener.status(this.status);
		const room = this.snapshot();
		if (room) listener.update(room, []);
		if (this.refusal) listener.refused(this.refusal);
		return () => void this.listeners.delete(listener);
	}

	close() {
		clearInterval(this.absenceTimer);
		this.failAnswers(new RoomApiError('You left the table.', 0));
		this.failArrivals(new RoomApiError('You left the table.', 0));
		this.session.close();
		for (const listener of this.listeners) listener.status('closed');
	}

	private apply(playerId: PlayerId, command: RoomCommand): RoomChange {
		const room = this.room;
		if (!room) throw new RoomApiError('Room not found.', 404);
		try {
			return applyRoomCommand(room, playerId, command, this.env);
		} catch (error) {
			if (error instanceof RoomError) throw new RoomApiError(error.message, error.status);
			throw error;
		}
	}

	private commit(change: RoomChange) {
		if (change.room === this.room) return;
		if (change.cues.length) this.session.send({ t: 'cues', revision: change.room.revision, cues: [...change.cues] });
		this.session.setState(change.room);
		this.show(change.room, change.cues);
	}

	private receive(msg: RoomMsg, from: PlayerId) {
		if (msg.t === 'cues') {
			this.cues.set(msg.revision, msg.cues);
			return;
		}
		if (msg.t === 'result') {
			const answer = this.answers.get(msg.id);
			this.answers.delete(msg.id);
			if (msg.ok) answer?.resolve();
			else answer?.reject(new RoomApiError(msg.error, msg.status));
			return;
		}
		if (!this.hosting) return;
		try {
			this.commit(this.apply(from, msg.command));
			this.session.send({ t: 'result', id: msg.id, ok: true }, from as string as PeerId);
		} catch (error) {
			if (!(error instanceof RoomApiError)) throw error;
			this.session.send(
				{ t: 'result', id: msg.id, ok: false, error: error.message, status: error.status },
				from as string as PeerId,
			);
		}
	}

	private show(room: Room, cues: readonly AnimationCue[]) {
		for (const revision of this.cues.keys()) if (revision <= room.revision) this.cues.delete(revision);
		this.keep({ state: room, version: this.session.version });
		for (const arrival of this.arrivals.splice(0)) arrival.resolve(room);
		const here = this.isSeated(room);
		if (this.seated && !here) {
			// The table goes on without this browser, which stops following it.
			this.refuse(new RoomApiError('You were removed from the table.', 403));
			clearInterval(this.absenceTimer);
			this.session.close();
			return;
		}
		this.seated = here;
		const snapshot = projectRoomSnapshot(room, this.playerId);
		const mine = projectCuesForViewer(cues, this.playerId);
		for (const listener of this.listeners) {
			listener.status(this.status);
			listener.update(snapshot, mine);
		}
	}

	/**
	 * A lobby does not wait on someone who closed the page: the browser that hosts takes them out once they have been
	 * gone a while, which also hands the room on when it was theirs to start. A game under way waits for its players.
	 */
	private pruneLobby() {
		const room = this.room;
		if (!this.hosting || this.session.status !== 'connected' || room?.phase !== 'lobby') {
			this.absentSince.clear();
			return;
		}
		const here = new Set(this.session.peers.filter(peer => peer.connected).map(peer => peer.id as string));
		const now = Date.now();
		for (const player of room.players) {
			if (here.has(player.id)) {
				this.absentSince.delete(player.id);
				continue;
			}
			const since = this.absentSince.get(player.id) ?? now;
			this.absentSince.set(player.id, since);
			if (now - since < LOBBY_ABSENCE_MS) continue;
			this.absentSince.delete(player.id);
			this.commit(this.apply(player.id, { type: 'leave' }));
		}
	}

	private isSeated(room: Room | undefined): boolean {
		return Boolean(room?.players.some(player => player.id === this.playerId));
	}

	private announce() {
		for (const listener of this.listeners) listener.status(this.status);
	}

	private refuse(error: RoomApiError) {
		this.refusal = error;
		this.failAnswers(error);
		this.failArrivals(error);
		for (const listener of this.listeners) listener.refused(error);
	}

	private failAnswers(error: RoomApiError) {
		for (const [id, answer] of this.answers) {
			this.answers.delete(id);
			answer.reject(error);
		}
	}

	private failArrivals(error: RoomApiError) {
		for (const arrival of this.arrivals.splice(0)) arrival.reject(error);
	}
}

/** A whole room from another browser, checked for what every screen reads first. */
function parseRoom(raw: unknown, code: string): Room {
	const room = raw as Partial<Room> | null;
	if (
		typeof room !== 'object' ||
		room === null ||
		room.version !== 3 ||
		room.code !== code ||
		typeof room.revision !== 'number' ||
		!Array.isArray(room.players)
	)
		throw new TypeError('not a room of this table');
	return room as Room;
}
