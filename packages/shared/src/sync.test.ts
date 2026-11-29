import { describe, expect, test } from 'bun:test';
import { StateFeed, StateMirror } from './sync';

type Table = { turn: number; market: string[]; players: { id: string; hand: number }[]; settings: { mapId: string } };

const start: Table = {
	turn: 1,
	market: ['red', 'blue', 'green'],
	players: [
		{ id: 'a', hand: 4 },
		{ id: 'b', hand: 4 },
	],
	settings: { mapId: 'usa' },
};
const drawn: Table = { ...start, turn: 2, players: [{ id: 'a', hand: 5 }, start.players[1]!] };

describe('state sync', () => {
	test('a mirror rebuilds every state the feed is given: whole first, then as patches', () => {
		const feed = new StateFeed<Table>();
		const mirror = new StateMirror<Table>();
		const first = feed.next(start)!;
		expect(first.t).toBe('state');
		expect(mirror.apply(first)).toEqual(start);
		const second = feed.next(drawn)!;
		expect(second.t).toBe('patch');
		expect(mirror.apply(second)).toEqual(drawn);
		expect(feed.next(structuredClone(drawn))).toBeNull();
	});

	test('a patch leaves every untouched part of the mirrored state as the same object', () => {
		const feed = new StateFeed<Table>();
		const mirror = new StateMirror<Table>();
		const before = mirror.apply(feed.next(start)!) as Table;
		const after = mirror.apply(feed.next(structuredClone(drawn))!) as Table;
		expect(after.settings).toBe(before.settings);
		expect(after.players[1]).toBe(before.players[1]);
		expect(after.players[0]).not.toBe(before.players[0]);
		expect(Object.isFrozen(after.players[0])).toBe(true);
	});

	test('a mirror that missed a message reports it lost until it is given the whole state again', () => {
		const feed = new StateFeed<Table>();
		const mirror = new StateMirror<Table>();
		mirror.apply(feed.next(start)!);
		feed.next(drawn);
		const third = { ...drawn, turn: 3 };
		const skipped = feed.next(third)!;
		expect(mirror.apply(skipped)).toBe('lost');
		expect(mirror.apply(feed.whole()!)).toEqual(third);
		const fourth = { ...third, turn: 4 };
		expect(mirror.apply(feed.next(fourth)!)).toEqual(fourth);
	});

	test('after a reset a mirror takes only a whole state, which a fresh feed starts with', () => {
		const feed = new StateFeed<Table>();
		const mirror = new StateMirror<Table>();
		mirror.apply(feed.next(start)!);
		mirror.reset();
		expect(mirror.apply(feed.next(drawn)!)).toBe('lost');
		const reconnected = new StateFeed<Table>();
		expect(mirror.apply(reconnected.next(drawn)!)).toEqual(drawn);
		const third = { ...drawn, turn: 3 };
		expect(mirror.apply(reconnected.next(third)!)).toEqual(third);
	});
});
