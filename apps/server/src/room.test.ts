import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseBotCommand, isGameOver, type Command, type GameState, type StocksView } from '@repo/game';
import { roomStateMsg, type RoomSnapshot, type RoomStreamEvent, type SessionCredentials } from '@repo/shared/protocol';
import { StateMirror } from '@repo/shared/sync';
import { createRequestHandler } from './app';
import { hashSessionToken } from './auth';
import { RoomService } from './room-service';
import { RoomStore } from './room-store';
import { RoomStreams } from './room-streams';

type Body = { ok: true; room: RoomSnapshot | null; credentials?: SessionCredentials } | { ok: false; error: string };

interface Context {
	store: RoomStore;
	// Every response body and stream chunk the clients received, to search for secrets.
	seen: string[];
	send: (method: string, path: string, token?: string, body?: unknown) => Promise<Response>;
}

interface Table {
	code: string;
	alice: SessionCredentials;
	bob: SessionCredentials;
}

const stores: RoomStore[] = [];
const databaseFiles: string[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
	for (const filename of databaseFiles.splice(0)) {
		for (const suffix of ['', '-wal', '-shm']) if (existsSync(filename + suffix)) unlinkSync(filename + suffix);
	}
});

function setup({ filename = ':memory:', enableDebugSeeds = true } = {}): Context {
	const store = new RoomStore(filename);
	stores.push(store);
	const service = new RoomService(store, new RoomStreams(), {
		enableDebugSeeds,
		createCode: () => 'ABC234',
		now: () => new Date('2026-07-20T12:00:00.000Z'),
	});
	const handler = createRequestHandler({ service });
	const seen: string[] = [];
	return {
		store,
		seen,
		send: async (method, path, token, body) => {
			const headers = new Headers();
			if (token) headers.set('Authorization', `Bearer ${token}`);
			if (body !== undefined) headers.set('Content-Type', 'application/json');
			const response = await handler(
				new Request(`http://test.local${path}`, {
					method,
					headers,
					...(body !== undefined ? { body: JSON.stringify(body) } : {}),
				}),
			);
			if (response.headers.get('Content-Type')?.startsWith('application/json')) {
				seen.push(await response.clone().text());
			}
			return response;
		},
	};
}

async function roomOf(response: Response): Promise<RoomSnapshot> {
	const body = (await response.json()) as Body;
	if (!body.ok) throw new Error(`${response.status}: ${body.error}`);
	if (!body.room) throw new Error('Expected a room.');
	return body.room;
}

async function seatOf(response: Response): Promise<{ room: RoomSnapshot; credentials: SessionCredentials }> {
	const body = (await response.json()) as Body;
	if (!body.ok || !body.room || !body.credentials) throw new Error(`Expected new credentials, got ${response.status}`);
	return { room: body.room, credentials: body.credentials };
}

async function openTable(context: Context, settings: Record<string, unknown> = {}): Promise<Table> {
	const created = await context.send('POST', '/api/rooms', undefined, {
		name: 'Alice',
		color: 'red',
		settings: { maxPlayers: 2, debugSeed: 'server-test', ...settings },
	});
	expect(created.status).toBe(201);
	const host = await seatOf(created);
	const joined = await context.send('POST', `/api/rooms/${host.room.code}/join`, undefined, {
		name: 'Bob',
		color: 'blue',
	});
	expect(joined.status).toBe(200);
	const guest = await seatOf(joined);
	return { code: host.room.code, alice: host.credentials, bob: guest.credentials };
}

async function startTable(context: Context, settings: Record<string, unknown> = {}): Promise<Table> {
	const table = await openTable(context, settings);
	for (const player of [table.alice, table.bob]) {
		expect(
			(await context.send('POST', `/api/rooms/${table.code}/ready`, player.sessionToken, { ready: true })).status,
		).toBe(200);
	}
	expect((await context.send('POST', `/api/rooms/${table.code}/start`, table.alice.sessionToken)).status).toBe(200);
	return table;
}

function gameOf(context: Context, code: string): GameState {
	const game = context.store.getRoom(code)?.game;
	if (!game) throw new Error('Expected a game.');
	return game;
}

function act(
	context: Context,
	table: Table,
	player: SessionCredentials,
	action: Record<string, unknown>,
	actionId: string,
	expectedRevision = context.store.getRoom(table.code)!.revision,
): Promise<Response> {
	return context.send('POST', `/api/rooms/${table.code}/actions`, player.sessionToken, {
		expectedRevision,
		actionId,
		action,
	});
}

// The move a bot would make for whoever is to act, so a test can play a real game through the HTTP API.
function nextMove(context: Context, table: Table): { cmd: Command; player: SessionCredentials } {
	const planning = structuredClone(gameOf(context, table.code));
	for (const player of planning.players) player.isBot = true;
	const cmd = chooseBotCommand(planning);
	if (!cmd) throw new Error('No bot could move.');
	return { cmd, player: cmd.playerId === table.alice.playerId ? table.alice : table.bob };
}

async function playMove(context: Context, table: Table, actionId: string): Promise<Command> {
	const { cmd, player } = nextMove(context, table);
	const response = await act(context, table, player, cmd, actionId);
	if (response.status !== 200) throw new Error(`${cmd.type} was refused: ${await response.text()}`);
	return cmd;
}

class EventReader {
	private buffer = '';
	private readonly decoder = new TextDecoder();
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

	constructor(
		response: Response,
		private readonly seen: string[],
	) {
		expect(response.status).toBe(200);
		this.reader = response.body!.getReader();
	}

	async next(): Promise<RoomStreamEvent | 'ended'> {
		for (;;) {
			const end = this.buffer.indexOf('\n\n');
			if (end >= 0) {
				const block = this.buffer.slice(0, end);
				this.buffer = this.buffer.slice(end + 2);
				const data = block.split('\n').find(line => line.startsWith('data: '));
				if (data) return JSON.parse(data.slice(6)) as RoomStreamEvent;
				continue;
			}
			const chunk = await this.reader.read();
			if (chunk.done) return 'ended';
			const text = this.decoder.decode(chunk.value, { stream: true });
			this.seen.push(text);
			this.buffer += text;
		}
	}

	cancel(): Promise<void> {
		return this.reader.cancel();
	}
}

describe('sessions', () => {
	test('only a session token authenticates: a public player id, a bad token or no token is refused with 401', async () => {
		const context = setup();
		const table = await openTable(context);
		const room = await roomOf(await context.send('GET', `/api/rooms/${table.code}`, table.alice.sessionToken));
		expect(room.players.map(player => player.id)).toEqual([table.alice.playerId, table.bob.playerId]);
		expect(room.viewerId).toBe(table.alice.playerId);

		for (const token of [table.bob.playerId, 'not-a-session-token-at-all', undefined]) {
			for (const [method, path, body] of [
				['GET', `/api/rooms/${table.code}`],
				['GET', `/api/rooms/${table.code}/events`],
				['POST', `/api/rooms/${table.code}/ready`, { ready: true }],
				['POST', `/api/rooms/${table.code}/actions`, { expectedRevision: 1, actionId: 'a', action: { type: 'pass' } }],
			] as const) {
				expect({ token, path, status: (await context.send(method, path, token, body)).status }).toEqual({
					token,
					path,
					status: 401,
				});
			}
		}
		expect((await context.send('GET', '/api/rooms/current', table.bob.playerId)).status).toBe(401);
		expect(await (await context.send('GET', '/api/rooms/current')).json()).toEqual({ ok: true, room: null });
		const current = await roomOf(await context.send('GET', '/api/rooms/current', table.bob.sessionToken));
		expect([current.code, current.viewerId]).toEqual([table.code, table.bob.playerId]);
	});

	test('session tokens never appear in snapshots, stream events or the database, which keeps only their hash', async () => {
		const context = setup();
		const table = await startTable(context);
		const stream = new EventReader(
			await context.send('GET', `/api/rooms/${table.code}/events`, table.bob.sessionToken),
			context.seen,
		);
		await stream.next();
		await playMove(context, table, 'move-1');
		await stream.next();
		await stream.cancel();

		const tables = ['sessions', 'rooms', 'room_members', 'accepted_game_actions'].map(name =>
			context.store.database.query(`SELECT * FROM ${name}`).all(),
		);
		const stored = JSON.stringify(tables);
		const sent = context.seen
			.join('\n')
			.replaceAll(JSON.stringify(table.alice), '')
			.replaceAll(JSON.stringify(table.bob), '');
		for (const { sessionToken } of [table.alice, table.bob]) {
			expect(stored).not.toContain(sessionToken);
			// The only response that carries a token is the one that minted it.
			expect(context.seen.filter(text => text.includes(sessionToken))).toHaveLength(1);
			expect(sent).not.toContain(sessionToken);
		}
		expect(context.store.database.query('SELECT token_hash, player_id FROM sessions ORDER BY rowid').all()).toEqual([
			{ token_hash: hashSessionToken(table.alice.sessionToken), player_id: table.alice.playerId },
			{ token_hash: hashSessionToken(table.bob.sessionToken), player_id: table.bob.playerId },
		]);
	});

	test('a playerId forged into an action is replaced by the authenticated player', async () => {
		const context = setup();
		const table = await startTable(context);
		const offers = gameOf(context, table.code).openingTicketOffers;
		const asAlice = (ticketIds: string[]) => ({
			type: 'keep-opening-tickets',
			playerId: table.alice.playerId,
			ticketIds,
		});

		const stolen = await act(context, table, table.bob, asAlice(offers[table.alice.playerId]!.slice(0, 2)), 'steal');
		expect(stolen.status).toBe(422);
		const own = await act(context, table, table.bob, asAlice(offers[table.bob.playerId]!.slice(0, 2)), 'own');
		expect(own.status).toBe(200);
		const game = gameOf(context, table.code);
		expect(Object.keys(game.openingTicketOffers)).toEqual([table.alice.playerId]);
		expect(game.players.find(player => player.id === table.bob.playerId)!.tickets).toEqual(
			offers[table.bob.playerId]!.slice(0, 2),
		);
		expect(context.store.listAcceptedActions(table.code).map(item => item.playerId)).toEqual([table.bob.playerId]);
	});
});

describe('debug seeds', () => {
	test('a custom seed is refused with 403 unless the server enables debug seeds', async () => {
		const production = setup({ enableDebugSeeds: false });
		const refused = await production.send('POST', '/api/rooms', undefined, {
			name: 'Alice',
			color: 'red',
			settings: { debugSeed: 'pick-my-deck' },
		});
		expect(refused.status).toBe(403);
		expect(production.store.database.query('SELECT * FROM sessions').all()).toEqual([]);
		const created = await seatOf(
			await production.send('POST', '/api/rooms', undefined, { name: 'Alice', color: 'red' }),
		);
		expect(created.room.settings.customSeed).toBe(false);
		const update = await production.send(
			'POST',
			`/api/rooms/${created.room.code}/settings`,
			created.credentials.sessionToken,
			{
				debugSeed: 'pick-my-deck',
			},
		);
		expect(update.status).toBe(403);

		const debug = setup({ enableDebugSeeds: true });
		const table = await startTable(debug, { debugSeed: 'pick-my-deck' });
		expect(debug.store.getRoom(table.code)!.seed).toBe('pick-my-deck');
		const room = await roomOf(await debug.send('GET', `/api/rooms/${table.code}`, table.alice.sessionToken));
		expect(room.settings).toEqual({ mapId: 'usa', maxPlayers: 2, customSeed: true });
	});

	test('no snapshot or stream event shows the seed, chosen or random', async () => {
		for (const settings of [{ debugSeed: 'pick-my-deck' }, { debugSeed: undefined }]) {
			const context = setup();
			const table = await startTable(context, settings);
			const seed = context.store.getRoom(table.code)!.seed;
			const stream = new EventReader(
				await context.send('GET', `/api/rooms/${table.code}/events`, table.alice.sessionToken),
				context.seen,
			);
			await stream.next();
			await playMove(context, table, 'move-1');
			await stream.next();
			await stream.cancel();
			expect(context.seen.join('\n')).not.toContain(seed);
		}
	});
});

describe('room lifecycle', () => {
	test('readiness survives a join, and any settings change clears readiness for every player', async () => {
		const context = setup();
		const host = await seatOf(await context.send('POST', '/api/rooms', undefined, { name: 'Alice', color: 'red' }));
		const code = host.room.code;
		await context.send('POST', `/api/rooms/${code}/ready`, host.credentials.sessionToken, { ready: true });
		const guest = await seatOf(
			await context.send('POST', `/api/rooms/${code}/join`, undefined, { name: 'Bob', color: 'blue' }),
		);
		expect(guest.room.players.map(player => player.ready)).toEqual([true, false]);

		await context.send('POST', `/api/rooms/${code}/ready`, guest.credentials.sessionToken, { ready: true });
		const changed = await roomOf(
			await context.send('POST', `/api/rooms/${code}/settings`, host.credentials.sessionToken, { mapId: 'europe' }),
		);
		expect(changed.players.map(player => player.ready)).toEqual([false, false]);
	});

	test('only the host can remove a lobby player, and the removed player loses the room and its stream', async () => {
		const context = setup();
		const table = await openTable(context);
		const stream = new EventReader(
			await context.send('GET', `/api/rooms/${table.code}/events`, table.bob.sessionToken),
			context.seen,
		);
		await stream.next();

		const remove = (by: SessionCredentials, playerId: string) =>
			context.send('POST', `/api/rooms/${table.code}/remove`, by.sessionToken, { playerId });
		expect((await remove(table.bob, table.alice.playerId)).status).toBe(403);
		const removed = await roomOf(await remove(table.alice, table.bob.playerId));
		expect(removed.players.map(player => player.id)).toEqual([table.alice.playerId]);
		expect(await stream.next()).toBe('ended');
		expect(context.store.getCurrentRoom(table.bob.playerId)).toBeNull();
		expect((await context.send('GET', `/api/rooms/${table.code}`, table.bob.sessionToken)).status).toBe(403);
	});

	test('a live game cannot be left, only abandoned, which finishes it for everyone and refuses further actions', async () => {
		const context = setup();
		const table = await startTable(context);
		expect((await context.send('POST', `/api/rooms/${table.code}/leave`, table.bob.sessionToken)).status).toBe(409);

		const finished = await roomOf(
			await context.send('POST', `/api/rooms/${table.code}/abandon`, table.bob.sessionToken),
		);
		expect([finished.phase, finished.finishedReason]).toEqual(['finished', 'abandoned']);
		expect(context.store.getCurrentRoom(table.alice.playerId)).toBeNull();
		expect(context.store.getCurrentRoom(table.bob.playerId)).toBeNull();
		const offer = gameOf(context, table.code).openingTicketOffers[table.alice.playerId]!;
		const late = await act(context, table, table.alice, { type: 'keep-opening-tickets', ticketIds: offer }, 'late');
		expect(late.status).toBe(409);
	});
});

describe('authoritative game actions', () => {
	test('only the player whose turn it is may take a turn', async () => {
		const context = setup();
		const table = await startTable(context);
		await playMove(context, table, 'opening-1');
		await playMove(context, table, 'opening-2');
		const game = gameOf(context, table.code);
		const current = game.players[game.currentPlayerIndex]!.id === table.alice.playerId ? table.alice : table.bob;
		const other = current === table.alice ? table.bob : table.alice;
		expect((await act(context, table, other, { type: 'draw-train-deck' }, 'early')).status).toBe(422);
		expect((await act(context, table, current, { type: 'draw-train-deck' }, 'on-turn')).status).toBe(200);
	});

	test('a retried actionId is accepted once, even after the table moved on, and reusing it for another move or by another player is refused', async () => {
		const context = setup();
		const table = await startTable(context);
		const offers = gameOf(context, table.code).openingTicketOffers;
		const aliceKeep = { type: 'keep-opening-tickets', ticketIds: offers[table.alice.playerId]!.slice(0, 2) };
		const bobKeep = { type: 'keep-opening-tickets', ticketIds: offers[table.bob.playerId]!.slice(0, 2) };

		const first = await roomOf(await act(context, table, table.alice, aliceKeep, 'alice-opening'));
		const retry = await roomOf(await act(context, table, table.alice, aliceKeep, 'alice-opening'));
		expect(retry.revision).toBe(first.revision);
		await roomOf(await act(context, table, table.bob, bobKeep, 'bob-opening'));
		const late = await act(context, table, table.alice, aliceKeep, 'alice-opening', 1);
		expect(late.status).toBe(200);
		expect((await roomOf(late)).revision).toBe(first.revision + 1);
		expect(context.store.listAcceptedActions(table.code).map(item => item.actionId)).toEqual([
			'alice-opening',
			'bob-opening',
		]);

		expect((await act(context, table, table.alice, { type: 'draw-train-deck' }, 'alice-opening')).status).toBe(409);
		expect((await act(context, table, table.bob, aliceKeep, 'alice-opening')).status).toBe(409);
		expect(context.store.listAcceptedActions(table.code)).toHaveLength(2);
	});

	test('oversized actions are refused, and unknown fields never reach the stored move or history', async () => {
		const context = setup();
		const table = await startTable(context);
		const ticketIds = gameOf(context, table.code).openingTicketOffers[table.alice.playerId]!.slice(0, 2);
		const oversized = await act(
			context,
			table,
			table.alice,
			{ type: 'keep-opening-tickets', ticketIds: Array(1000).fill(ticketIds[0]) },
			'oversized',
		);
		expect(oversized.status).toBe(400);

		const padded = await act(
			context,
			table,
			table.alice,
			{ type: 'keep-opening-tickets', ticketIds, junk: 'x'.repeat(10_000) },
			'padded',
		);
		expect(padded.status).toBe(200);
		const stored: Command = { type: 'keep-opening-tickets', playerId: table.alice.playerId, ticketIds };
		expect(context.store.listAcceptedActions(table.code).map(item => item.action)).toEqual([stored]);
		expect(gameOf(context, table.code).history).toEqual([stored]);
		expect(JSON.stringify(context.store.database.query('SELECT * FROM rooms').all())).not.toContain('xxxx');
	});

	test('opening picks are accepted in either order against any revision, while a turn move against a stale revision is refused', async () => {
		for (const order of ['alice-first', 'bob-first']) {
			const context = setup();
			const table = await startTable(context);
			const started = context.store.getRoom(table.code)!.revision;
			const offers = gameOf(context, table.code).openingTicketOffers;
			const players = order === 'alice-first' ? [table.alice, table.bob] : [table.bob, table.alice];
			for (const player of players) {
				const keep = { type: 'keep-opening-tickets', ticketIds: offers[player.playerId]!.slice(0, 2) };
				expect((await act(context, table, player, keep, `${player.playerId}-opening`, started)).status).toBe(200);
			}
			const game = gameOf(context, table.code);
			expect(game.openingTicketOffers).toEqual({});
			expect(game.history.map(cmd => cmd.playerId)).toEqual(players.map(player => player.playerId));

			const current = game.players[game.currentPlayerIndex]!.id === table.alice.playerId ? table.alice : table.bob;
			const stale = await act(context, table, current, { type: 'draw-train-deck' }, 'stale', started + 1);
			expect(stale.status).toBe(409);
		}
	});

	test('a full game stores every accepted move once, and a reopened database restores the finished room exactly', async () => {
		const databasePath = join(tmpdir(), `ticket-to-ride-${crypto.randomUUID()}.sqlite`);
		databaseFiles.push(databasePath);
		const context = setup({ filename: databasePath });
		const table = await startTable(context);
		let moves = 0;
		while (!isGameOver(gameOf(context, table.code))) {
			if (moves > 1500) throw new Error('The game did not finish.');
			await playMove(context, table, `move-${moves}`);
			moves += 1;
		}

		const room = context.store.getRoom(table.code)!;
		expect([room.phase, room.finishedReason]).toEqual(['finished', 'game-over']);
		const accepted = context.store.listAcceptedActions(table.code);
		expect(accepted.map(item => item.action)).toEqual(room.game!.history);
		expect(accepted.at(-1)!.resultingRevision).toBe(room.revision);
		const final = await roomOf(await context.send('GET', `/api/rooms/${table.code}`, table.bob.sessionToken));
		expect(final.game!.finalResults).toHaveLength(2);

		context.store.close();
		stores.splice(stores.indexOf(context.store), 1);
		const reopened = new RoomStore(databasePath);
		stores.push(reopened);
		expect(reopened.getRoom(table.code)).toEqual(room);
		expect(reopened.listAcceptedActions(table.code)).toEqual(accepted);
		expect(reopened.getCurrentRoom(table.alice.playerId)).toBeNull();
		expect(reopened.resolveSession(hashSessionToken(table.alice.sessionToken))).toBe(table.alice.playerId);
	});

	test('a stored room whose game breaks a rule of the game is refused on load', async () => {
		const context = setup();
		const table = await startTable(context);
		const row = context.store.database
			.query<{ state_json: string }, [string]>('SELECT state_json FROM rooms WHERE code = ?')
			.get(table.code)!;
		const stored = JSON.parse(row.state_json);
		stored.game.state.trainDeck.pop();
		context.store.database
			.query('UPDATE rooms SET state_json = ? WHERE code = ?')
			.run(JSON.stringify(stored), table.code);
		expect(() => context.store.getRoom(table.code)).toThrow(/corrupt.*conservation/);
		expect(() => context.store.getCurrentRoom(table.alice.playerId)).toThrow(/corrupt/);
	});
});

describe('viewer projection and streams', () => {
	test('a snapshot shows opponents as counts only: no hand, tickets, offer, seed or deck order', async () => {
		const context = setup();
		const table = await startTable(context);
		const game = gameOf(context, table.code);
		const room = await roomOf(await context.send('GET', `/api/rooms/${table.code}`, table.alice.sessionToken));
		const bob = room.game!.players.find(player => player.id === table.bob.playerId)!;
		expect(Object.keys(bob).sort()).toEqual(
			['color', 'completedTicketCount', 'handCount', 'id', 'isBot', 'name', 'score', 'ticketCount', 'trains'].sort(),
		);
		expect(room.game!.self!.id).toBe(table.alice.playerId);
		const text = JSON.stringify(room);
		for (const ticketId of game.openingTicketOffers[table.bob.playerId]!) expect(text).not.toContain(`"${ticketId}"`);
		for (const key of ['"seed"', '"rng"', '"trainDeck"', '"destinationDeck"', '"history"'])
			expect(text).not.toContain(key);
	});

	test('on Pennsylvania players see their own shares and only the count of everyone else’s', async () => {
		const context = setup();
		const table = await startTable(context, { mapId: 'pennsylvania', debugSeed: 'stocks' });
		const holdings = () =>
			(gameOf(context, table.code).mechanics as { stocks: { holdings: Record<string, unknown[]> } }).stocks.holdings;
		for (let moves = 0; Object.values(holdings()).every(shares => shares.length === 0); moves += 1) {
			if (moves > 200) throw new Error('Nobody took a share.');
			await playMove(context, table, `move-${moves}`);
		}
		const held = holdings();
		for (const viewer of [table.alice, table.bob]) {
			const room = await roomOf(await context.send('GET', `/api/rooms/${table.code}`, viewer.sessionToken));
			const stocks = room.game!.mechanics.stocks as StocksView;
			expect(stocks.myShares).toEqual(held[viewer.playerId] as StocksView['myShares']);
			expect(stocks.shareCounts).toEqual(
				Object.fromEntries(Object.entries(held).map(([playerId, shares]) => [playerId, shares.length])),
			);
			expect(stocks.allHoldings).toBeUndefined();
			for (const event of room.game!.events) {
				if (event.type === 'take-shares' && event.playerId !== viewer.playerId) expect('company' in event).toBe(false);
			}
		}
	});

	test('a stream starts with the viewer’s snapshot, then sends patches and the viewer’s own cues that rebuild exactly the snapshot the viewer would fetch', async () => {
		const context = setup();
		const table = await startTable(context);
		const viewers = await Promise.all(
			[table.alice, table.bob].map(async player => ({
				player,
				mirror: new StateMirror<RoomSnapshot>(),
				reader: new EventReader(
					await context.send('GET', `/api/rooms/${table.code}/events`, player.sessionToken),
					context.seen,
				),
				deckCues: [] as unknown[],
			})),
		);
		const sync = async () => {
			for (const viewer of viewers) {
				const event = await viewer.reader.next();
				if (event === 'ended' || event.t === 'closed') throw new Error('The stream ended.');
				const state = viewer.mirror.apply(roomStateMsg(event)!);
				if (state === 'lost') throw new Error('A patch was lost.');
				const fetched = await roomOf(await context.send('GET', `/api/rooms/${table.code}`, viewer.player.sessionToken));
				expect(state).toEqual(fetched);
				for (const cue of event.t === 'patch' ? (event.cues ?? []) : []) {
					if (cue.cue === 'card-drawn' && cue.source === 'deck') viewer.deckCues.push(cue);
				}
			}
		};

		const first = await viewers[0]!.reader.next();
		expect(first !== 'ended' && first.t).toBe('snapshot');
		viewers[0]!.mirror.apply(roomStateMsg(first as RoomStreamEvent)!);
		const bobFirst = await viewers[1]!.reader.next();
		viewers[1]!.mirror.apply(roomStateMsg(bobFirst as RoomStreamEvent)!);

		await playMove(context, table, 'opening-1');
		await sync();
		await playMove(context, table, 'opening-2');
		await sync();
		const game = gameOf(context, table.code);
		const drawer = game.players[game.currentPlayerIndex]!.id === table.alice.playerId ? table.alice : table.bob;
		expect((await act(context, table, drawer, { type: 'draw-train-deck' }, 'deck-draw')).status).toBe(200);
		await sync();
		for (let moves = 0; moves < 6; moves += 1) {
			await playMove(context, table, `move-${moves}`);
			await sync();
		}

		const [aliceView, bobView] = viewers;
		const own = (drawer === table.alice ? aliceView : bobView)!.deckCues[0];
		const rival = (drawer === table.alice ? bobView : aliceView)!.deckCues[0];
		expect(own).toMatchObject({ playerId: drawer.playerId, private: { card: expect.any(String) } });
		expect(rival).toEqual({ cue: 'card-drawn', playerId: drawer.playerId, source: 'deck' });
		for (const viewer of viewers) await viewer.reader.cancel();
	});
});
