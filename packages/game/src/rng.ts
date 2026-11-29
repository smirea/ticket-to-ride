// Every random choice in a game reads and advances `GameState.rng`, so a save replays exactly.
export type RngState = { state: number };

/** FNV-1a of the seed text, never zero. */
export function hashSeed(seed: string): number {
	let value = 2166136261;
	for (let index = 0; index < seed.length; index += 1) {
		value ^= seed.charCodeAt(index);
		value = Math.imul(value, 16777619);
	}
	return value >>> 0 || 1;
}

export function createRng(seed: string | number): RngState {
	const normalized = typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
	return { state: normalized === 0 ? 0x9e3779b9 : normalized };
}

/** Mulberry32 step; mutates `rng.state` in place, which is safe inside immer drafts. */
export function nextFloat(rng: RngState): number {
	let value = (rng.state = (rng.state + 0x6d2b79f5) >>> 0);
	value = Math.imul(value ^ (value >>> 15), value | 1);
	value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
	return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

export function nextInt(rng: RngState, maxExclusive: number): number {
	if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
		throw new Error(`nextInt requires a positive integer bound, got ${maxExclusive}`);
	}
	return Math.floor(nextFloat(rng) * maxExclusive);
}

export function shuffle<T>(rng: RngState, items: readonly T[]): T[] {
	const copy = [...items];
	for (let index = copy.length - 1; index > 0; index -= 1) {
		const swap = nextInt(rng, index + 1);
		[copy[index], copy[swap]] = [copy[swap]!, copy[index]!];
	}
	return copy;
}

export function pickOne<T>(rng: RngState, items: readonly T[]): T {
	if (items.length === 0) throw new Error('pickOne called on an empty list');
	return items[nextInt(rng, items.length)]!;
}
