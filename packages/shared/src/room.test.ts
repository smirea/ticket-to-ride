import { describe, expect, test } from 'bun:test';
import { chooseBotCommand, type Command, type PlayerId } from '@repo/game';
import {
	applyRoomCommand,
	completedGame,
	createRoom,
	parseGameHistoryEntry,
	projectRoomSnapshot,
	RoomError,
	type Room,
	type RoomCommand,
} from './room';
import { parseRoomMsg } from './schemas';

const ALICE: PlayerId = 'p_alice';
const BOB: PlayerId = 'p_bob';
const env = (enableDebugSeeds = true) => ({
	now: () => new Date('2026-07-20T12:00:00.000Z'),
	createSeed: () => 'random-seed',
	createGameId: () => 'KQXM:game-1',
	enableDebugSeeds,
});

function apply(room: Room, playerId: PlayerId, command: RoomCommand): Room {
	return applyRoomCommand(room, playerId, command, env()).room;
}

/** The status a command is refused with, or 200 when it is taken. */
function status(room: Room, playerId: PlayerId, command: RoomCommand): number {
	try {
		applyRoomCommand(room, playerId, command, env());
		return 200;
	} catch (error) {
		if (error instanceof RoomError) return error.status;
		throw error;
	}
}

function openTable(settings: Record<string, unknown> = {}): Room {
	const room = createRoom(
		'KQXM',
		ALICE,
		{ name: 'Alice', color: 'red', settings: { maxPlayers: 2, debugSeed: 'room-test', ...settings } },
		env(),
	);
	return apply(room, BOB, { type: 'join', profile: { name: 'Bob', color: 'blue' } });
}

function startTable(): Room {
	let room = openTable();
	for (const player of [ALICE, BOB]) room = apply(room, player, { type: 'ready', ready: true });
	return apply(room, ALICE, { type: 'start' });
}

const act = (room: Room, action: unknown, actionId: string, expectedRevision = room.revision): RoomCommand => ({
	type: 'action',
	expectedRevision,
	actionId,
	action,
});

/** The move a bot would make for whoever is to act. */
function nextMove(room: Room): Command {
	const planning = structuredClone(room.game!);
	for (const player of planning.players) player.isBot = true;
	const cmd = chooseBotCommand(planning);
	if (!cmd) throw new Error('No bot could move.');
	return cmd;
}

function playMove(room: Room, actionId: string): Room {
	const cmd = nextMove(room);
	return apply(room, cmd.playerId, act(room, cmd, actionId));
}

describe('room lifecycle', () => {
	test('readiness survives a join, and any settings change clears readiness for every player', () => {
		let room = createRoom('KQXM', ALICE, { name: 'Alice', color: 'red' }, env());
		room = apply(room, ALICE, { type: 'ready', ready: true });
		room = apply(room, BOB, { type: 'join', profile: { name: 'Bob', color: 'blue' } });
		expect(room.players.map(player => player.ready)).toEqual([true, false]);
		room = apply(room, BOB, { type: 'ready', ready: true });
		room = apply(room, ALICE, { type: 'settings', settings: { mapId: 'europe' } });
		expect(room.players.map(player => player.ready)).toEqual([false, false]);
	});

	test('a full table, a taken color and a game under way each refuse a newcomer', () => {
		const room = openTable();
		const carol: RoomCommand = { type: 'join', profile: { name: 'Carol', color: 'green' } };
		expect(status(room, 'p_carol', carol)).toBe(409);
		const roomy = openTable({ maxPlayers: 3 });
		expect(status(roomy, 'p_carol', { type: 'join', profile: { name: 'Carol', color: 'blue' } })).toBe(409);
		expect(status(roomy, 'p_carol', carol)).toBe(200);
		expect(status(startTable(), 'p_carol', carol)).toBe(409);
	});

	test('only the host can remove a lobby player, and the removed player is no longer at the table', () => {
		const room = openTable();
		expect(status(room, BOB, { type: 'remove', playerId: ALICE })).toBe(403);
		const removed = apply(room, ALICE, { type: 'remove', playerId: BOB });
		expect(removed.players.map(player => player.id)).toEqual([ALICE]);
		expect(status(removed, BOB, { type: 'ready', ready: true })).toBe(403);
	});

	test('when the host leaves the lobby, the next player hosts the table', () => {
		const room = apply(openTable(), ALICE, { type: 'leave' });
		expect([room.hostId, room.players.map(player => player.id)]).toEqual([BOB, [BOB]]);
	});

	test('a live game cannot be left, only abandoned, which finishes it for everyone and refuses further actions', () => {
		const room = startTable();
		expect(status(room, BOB, { type: 'leave' })).toBe(409);
		const finished = apply(room, BOB, { type: 'abandon' });
		expect([finished.phase, finished.finishedReason]).toEqual(['finished', 'abandoned']);
		const offer = finished.game!.openingTicketOffers[ALICE]!;
		expect(status(finished, ALICE, act(finished, { type: 'keep-opening-tickets', ticketIds: offer }, 'late'))).toBe(
			409,
		);
	});

	test('a custom seed is refused unless the host of the table takes debug seeds', () => {
		const create = (enabled: boolean) =>
			createRoom('KQXM', ALICE, { name: 'Alice', color: 'red', settings: { debugSeed: 'chosen' } }, env(enabled));
		expect(() => create(false)).toThrow('debug table');
		const room = create(true);
		expect([room.seed, room.settings.customSeed]).toEqual(['chosen', true]);
		expect(JSON.stringify(projectRoomSnapshot(room, ALICE))).not.toContain('chosen');
	});
});

describe('game actions', () => {
	test('only the player whose turn it is may take a turn', () => {
		let room = startTable();
		room = playMove(room, 'opening-1');
		room = playMove(room, 'opening-2');
		const current = room.game!.players[room.game!.currentPlayerIndex]!.id;
		const other = current === ALICE ? BOB : ALICE;
		expect(status(room, other, act(room, { type: 'draw-train-deck' }, 'early'))).toBe(422);
		expect(status(room, current, act(room, { type: 'draw-train-deck' }, 'on-turn'))).toBe(200);
	});

	test('a playerId forged into an action is replaced by the player who sent it', () => {
		const room = startTable();
		const ticketIds = room.game!.openingTicketOffers[BOB]!.slice(0, 2);
		const forged = { type: 'keep-opening-tickets', playerId: ALICE, ticketIds };
		const next = apply(room, BOB, act(room, forged, 'forged'));
		expect(next.game!.history.map(cmd => cmd.playerId)).toEqual([BOB]);
	});

	test('a retried actionId is accepted once, even after the table moved on, and reusing it for another move or by another player is refused', () => {
		let room = startTable();
		const offers = room.game!.openingTicketOffers;
		const aliceKeep = { type: 'keep-opening-tickets', ticketIds: offers[ALICE]!.slice(0, 2) };
		const bobKeep = { type: 'keep-opening-tickets', ticketIds: offers[BOB]!.slice(0, 2) };

		const first = apply(room, ALICE, act(room, aliceKeep, 'alice-opening'));
		expect(apply(first, ALICE, act(first, aliceKeep, 'alice-opening'))).toBe(first);
		room = apply(first, BOB, act(first, bobKeep, 'bob-opening'));
		expect(apply(room, ALICE, act(room, aliceKeep, 'alice-opening', 1))).toBe(room);
		expect(room.accepted.map(item => item.actionId)).toEqual(['alice-opening', 'bob-opening']);

		expect(status(room, ALICE, act(room, { type: 'draw-train-deck' }, 'alice-opening'))).toBe(409);
		expect(status(room, BOB, act(room, aliceKeep, 'alice-opening'))).toBe(409);
	});

	test('opening picks are accepted in either order against any revision, while a turn move against a stale revision is refused', () => {
		for (const players of [
			[ALICE, BOB],
			[BOB, ALICE],
		]) {
			let room = startTable();
			const started = room.revision;
			const offers = room.game!.openingTicketOffers;
			for (const player of players) {
				const keep = { type: 'keep-opening-tickets', ticketIds: offers[player]!.slice(0, 2) };
				room = apply(room, player, act(room, keep, `${player}-opening`, started));
			}
			expect(room.game!.openingTicketOffers).toEqual({});
			expect(room.game!.history.map(cmd => cmd.playerId)).toEqual(players);
			const current = room.game!.players[room.game!.currentPlayerIndex]!.id;
			expect(status(room, current, act(room, { type: 'draw-train-deck' }, 'stale', started + 1))).toBe(409);
		}
	});

	test('a game played to its end finishes the room, and a command never changes the room it was given', () => {
		let room = startTable();
		const before = JSON.stringify(room);
		const started = room;
		for (let move = 0; room.phase === 'playing'; move += 1) {
			if (move > 4000) throw new Error('The game did not finish.');
			room = playMove(room, `move-${move}`);
		}
		expect([room.phase, room.finishedReason]).toEqual(['finished', 'game-over']);
		expect(room.gameId).toBe('KQXM:game-1');
		const report = completedGame(room);
		expect(report?.id).toBe('KQXM:game-1');
		expect(report?.entry.roomCode).toBe('KQXM');
		expect(report?.entry.players).toHaveLength(2);
		expect(parseGameHistoryEntry(report!.entry, report!.id)).toEqual(report!.entry);
		expect(JSON.stringify(started)).toBe(before);
	});

	test('abandoned games do not produce a finished-game report', () => {
		const finished = apply(startTable(), BOB, { type: 'abandon' });
		expect(completedGame(finished)).toBeNull();
	});
});

describe('what a player sees', () => {
	test('a snapshot shows opponents as counts only: no hand, tickets, offer, seed or deck order', () => {
		let room = startTable();
		room = playMove(room, 'opening-1');
		room = playMove(room, 'opening-2');
		const snapshot = projectRoomSnapshot(room, ALICE);
		const text = JSON.stringify(snapshot);
		expect(text).not.toContain('room-test');
		const bob = room.game!.players.find(player => player.id === BOB)!;
		for (const ticketId of bob.tickets) expect(text).not.toContain(`"${ticketId}"`);
		expect(snapshot.viewerId).toBe(ALICE);
	});
});

describe('what crosses the table', () => {
	test('every kind of message a browser sends is taken, and anything else is refused', () => {
		const messages = [
			{ t: 'request', id: 'r1', command: { type: 'join', profile: { name: 'Bob', color: 'blue' } } },
			{
				t: 'request',
				id: 'r2',
				command: { type: 'action', expectedRevision: 3, actionId: 'a1', action: { type: 'pass' } },
			},
			{ t: 'result', id: 'r1', ok: true },
			{ t: 'result', id: 'r1', ok: false, error: 'This room is full.', status: 409 },
			{ t: 'cues', revision: 4, cues: [{ cue: 'turn-start', playerId: BOB }] },
		];
		for (const message of messages) expect(parseRoomMsg(structuredClone(message)) as unknown).toEqual(message);
		expect(() => parseRoomMsg({ t: 'request', id: 'r3', command: { type: 'join', profile: { name: '' } } })).toThrow();
		expect(() => parseRoomMsg({ t: 'state', room: {} })).toThrow();
	});
});
