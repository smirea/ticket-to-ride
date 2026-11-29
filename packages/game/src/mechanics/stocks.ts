import type { PlayerId } from '../ids';
import type { Route } from '../maps/types';
import { gameMap, isGameOver, shuffleWithState } from '../rules';
import type { GameState, Player } from '../state';
import { hasOnlyKeys, intIn, isRecord, stringOf } from './parse';
import type { ClaimOptions, Mechanic, ScoreLine } from './types';

export interface StockShare {
	company: string;
	number: number;
}

export interface Railroad {
	short: string;
	shares: number;
	// Points for the 1st, 2nd, ... largest holder, as printed on the railroad's shares.
	points: readonly number[];
}

export interface StocksView {
	// Shares taken from each railroad's pile; pile heights are public.
	taken: Record<string, number>;
	myShares: StockShare[];
	shareCounts: Record<PlayerId, number>;
	// Every holding, once the game is over.
	allHoldings?: Record<PlayerId, StockShare[]>;
	dummy?: { count: number; revealed?: StockShare[]; shares?: StockShare[] };
}

declare module './types' {
	interface MechanicStateMap {
		stocks: {
			// Shares taken from each railroad's pile; the next share is number `taken + 1`.
			taken: Record<string, number>;
			holdings: Record<PlayerId, StockShare[]>;
			// The 2-player dummy shareholder; `revealed` is the half counted at the end.
			dummy?: { shares: StockShare[]; revealed?: StockShare[] };
		};
	}
	interface MechanicViewMap {
		stocks: StocksView;
	}
	interface ClaimOptions {
		stockCompany?: string;
		dummyCompany?: string;
	}
	interface MechanicEventMap {
		'take-shares': { company?: string; dummyCompany?: string };
	}
}

export const RAILROADS: Readonly<Record<string, Railroad>> = {
	'pennsylvania-railroad': { short: 'PRR', shares: 15, points: [30, 21, 14, 9, 6] },
	'baltimore-ohio-railroad': { short: 'B&O', shares: 10, points: [20, 14, 9, 5, 2] },
	'erie-lackawanna-railway': { short: 'Erie', shares: 8, points: [16, 10, 5, 1] },
	'reading-railroad': { short: 'Reading', shares: 7, points: [14, 9, 5] },
	'lehigh-valley-railroad': { short: 'Lehigh', shares: 6, points: [12, 7, 3] },
	'new-york-central-system': { short: 'NYC', shares: 5, points: [10, 6, 3] },
	'western-maryland-railway': { short: 'WM', shares: 4, points: [9, 5] },
	'jersey-central-line': { short: 'JCL', shares: 3, points: [8, 5] },
	'buffalo-rochester-pittsburgh-railway': { short: 'BR&P', shares: 2, points: [7, 4] },
};

export const DUMMY = 'dummy';
const RANKS = ['1st', '2nd', '3rd', '4th', '5th'];

export function railroad(company: string): Railroad {
	const table = RAILROADS[company];
	if (!table) throw new Error(`Unknown railroad ${company}.`);
	return table;
}

export function stocksState(state: GameState): NonNullable<GameState['mechanics']['stocks']> {
	const stocks = state.mechanics.stocks;
	if (!stocks) throw new Error('This game has no stock shares.');
	return stocks;
}

export function hasDummy(state: GameState): boolean {
	return state.players.length === 2;
}

export function sharesLeft(state: GameState, company: string): number {
	return railroad(company).shares - (stocksState(state).taken[company] ?? 0);
}

export function routeCompanies(route: Route): readonly string[] {
	return route.spec.stockCompanies ?? [];
}

export function availableCompanies(state: GameState, route: Route, taken = stocksState(state).taken): string[] {
	return routeCompanies(route).filter(company => (taken[company] ?? 0) < railroad(company).shares);
}

export interface Standing {
	holderId: string;
	count: number;
	rank: number;
	points: number;
}

// Most shares ranks first; equal counts go to whoever holds the lowest-numbered share, as they invested first.
export function companyStandings(company: string, holdings: ReadonlyMap<string, readonly StockShare[]>): Standing[] {
	const { points } = railroad(company);
	return [...holdings]
		.map(([holderId, shares]) => {
			const own = shares.filter(share => share.company === company);
			return { holderId, count: own.length, first: Math.min(...own.map(share => share.number)) };
		})
		.filter(entry => entry.count > 0)
		.sort((left, right) => right.count - left.count || left.first - right.first)
		.map((entry, index) => ({
			holderId: entry.holderId,
			count: entry.count,
			rank: index + 1,
			points: entry.holderId === DUMMY ? 0 : (points[index] ?? 0),
		}));
}

function holdingsMap(state: GameState, dummyShares?: readonly StockShare[]): Map<string, readonly StockShare[]> {
	const stocks = stocksState(state);
	const holdings = new Map<string, readonly StockShare[]>(
		state.players.map(player => [player.id, stocks.holdings[player.id] ?? []]),
	);
	if (dummyShares) holdings.set(DUMMY, dummyShares);
	return holdings;
}

function totalPoints(holdings: ReadonlyMap<string, readonly StockShare[]>): Map<string, number> {
	const totals = new Map([...holdings.keys()].map(holderId => [holderId, 0]));
	const companies = new Set([...holdings.values()].flatMap(shares => shares.map(share => share.company)));
	for (const company of companies) {
		for (const standing of companyStandings(company, holdings)) {
			totals.set(standing.holderId, totals.get(standing.holderId)! + standing.points);
		}
	}
	return totals;
}

export interface ShareChoice {
	company?: string;
	dummyCompany?: string;
}

function pickValue(state: GameState, player: Player, choice: ShareChoice): number {
	const stocks = stocksState(state);
	const holdings = holdingsMap(state, stocks.dummy?.shares);
	const taken = { ...stocks.taken };
	const give = (holderId: string, company: string | undefined) => {
		if (!company) return;
		taken[company] = (taken[company] ?? 0) + 1;
		holdings.set(holderId, [...(holdings.get(holderId) ?? []), { company, number: taken[company] }]);
	};
	give(player.id, choice.company);
	give(DUMMY, choice.dummyCompany);
	const totals = totalPoints(holdings);
	const rivals = state.players.filter(other => other.id !== player.id).map(other => totals.get(other.id) ?? 0);
	return (totals.get(player.id) ?? 0) - Math.max(0, ...rivals);
}

// Every legal share pick on a route, narrowed to the parts `fixed` already decides.
export function shareChoices(state: GameState, route: Route, fixed: ClaimOptions = {}): ShareChoice[] {
	const stocks = stocksState(state);
	const companies = fixed.stockCompany ? [fixed.stockCompany] : availableCompanies(state, route);
	return companies.flatMap(company => {
		if (!hasDummy(state)) return [{ company }];
		const taken = { ...stocks.taken, [company]: (stocks.taken[company] ?? 0) + 1 };
		const dummyOptions = fixed.dummyCompany ? [fixed.dummyCompany] : availableCompanies(state, route, taken);
		return dummyOptions.length ? dummyOptions.map(dummyCompany => ({ company, dummyCompany })) : [{ company }];
	});
}

// What a claim takes when its options leave a choice open: the share that most improves the claimer's lead.
export function bestShareChoice(state: GameState, player: Player, route: Route, fixed: ClaimOptions = {}): ShareChoice {
	// Bigger untouched pots are worth more later, so they break ties between equal immediate gains.
	const potential = (company: string | undefined) =>
		company ? (railroad(company).points[0]! * sharesLeft(state, company)) / railroad(company).shares : 0;
	let best: { choice: ShareChoice; value: number; potential: number } | undefined;
	for (const choice of shareChoices(state, route, fixed)) {
		const value = pickValue(state, player, choice);
		const tieBreak = potential(choice.company) - potential(choice.dummyCompany);
		if (!best || value > best.value || (value === best.value && tieBreak > best.potential)) {
			best = { choice, value, potential: tieBreak };
		}
	}
	return best?.choice ?? {};
}

function validateChoice(state: GameState, route: Route, options: ClaimOptions | undefined): string | undefined {
	if (!options) return undefined;
	const { stockCompany, dummyCompany } = options;
	if (stockCompany !== undefined && !availableCompanies(state, route).includes(stockCompany)) {
		return 'Choose a railroad on this route that still has shares.';
	}
	if (dummyCompany === undefined) return undefined;
	if (!hasDummy(state)) return 'Only 2-player games have a dummy shareholder.';
	if (stockCompany === undefined) return 'Choose your own share before the dummy’s.';
	const taken = { ...stocksState(state).taken };
	taken[stockCompany] = (taken[stockCompany] ?? 0) + 1;
	if (!availableCompanies(state, route, taken).includes(dummyCompany)) {
		return 'Choose a railroad on this route that still has a share for the dummy.';
	}
	return undefined;
}

function take(draft: GameState, holder: StockShare[], company: string): void {
	const stocks = stocksState(draft);
	stocks.taken[company] = (stocks.taken[company] ?? 0) + 1;
	holder.push({ company, number: stocks.taken[company] });
}

// The dummy's shares are shuffled and only half (rounded up) are revealed and counted; the draw is kept in state.
function revealDummy(draft: GameState): StockShare[] | undefined {
	const dummy = stocksState(draft).dummy;
	if (!dummy) return undefined;
	dummy.revealed ??= shuffleWithState(draft, dummy.shares).slice(0, Math.ceil(dummy.shares.length / 2));
	return dummy.revealed;
}

export function companyName(state: GameState, company: string): string {
	return gameMap(state).companies.find(item => item.id === company)?.name ?? company;
}

function copyShares(shares: readonly StockShare[]): StockShare[] {
	return shares.map(share => ({ company: share.company, number: share.number }));
}

function validShares(value: unknown): value is StockShare[] {
	return (
		Array.isArray(value) &&
		value.every(
			share =>
				isRecord(share) &&
				hasOnlyKeys(share, ['company', 'number']) &&
				typeof share.company === 'string' &&
				RAILROADS[share.company] !== undefined &&
				intIn(share.number, 1, RAILROADS[share.company]!.shares) !== undefined,
		)
	);
}

export const stocks: Mechanic = {
	id: 'stocks',
	eventTypes: ['take-shares'],
	validate(map) {
		const missing = map.companies.filter(company => !RAILROADS[company.id]);
		return missing.length ? `railroads ${missing.map(company => company.id)} have no share table.` : undefined;
	},
	setup(draft) {
		draft.mechanics.stocks = {
			taken: {},
			holdings: Object.fromEntries(draft.players.map(player => [player.id, []])),
			...(hasDummy(draft) ? { dummy: { shares: [] } } : {}),
		};
	},
	parseClaimOptions(raw) {
		const picked: Partial<ClaimOptions> = {};
		for (const key of ['stockCompany', 'dummyCompany'] as const) {
			if (raw[key] === undefined) continue;
			const value = stringOf(raw[key], 64);
			if (value === undefined) return `${key} must be a railroad id.`;
			picked[key] = value;
		}
		return picked;
	},
	claimOptionChoices(state, _player, route) {
		return shareChoices(state, route).map(choice => ({
			...(choice.company ? { stockCompany: choice.company } : {}),
			...(choice.dummyCompany ? { dummyCompany: choice.dummyCompany } : {}),
		}));
	},
	validateClaim(state, _player, route, claim) {
		return validateChoice(state, route, claim.options);
	},
	onClaim(draft, player, route, claim) {
		const choice = bestShareChoice(draft, player, route, claim.options);
		if (!choice.company) return;
		const stocks = stocksState(draft);
		take(draft, (stocks.holdings[player.id] ??= []), choice.company);
		if (choice.dummyCompany && stocks.dummy) take(draft, stocks.dummy.shares, choice.dummyCompany);
		draft.events.push({
			type: 'take-shares',
			playerId: player.id,
			turnNumber: draft.turnNumber,
			company: choice.company,
			...(choice.dummyCompany ? { dummyCompany: choice.dummyCompany } : {}),
		});
	},
	scoring(draft) {
		const holdings = holdingsMap(draft, revealDummy(draft));
		const lines = new Map<string, ScoreLine[]>(draft.players.map(player => [player.id, []]));
		for (const company of gameMap(draft).companies) {
			for (const standing of companyStandings(company.id, holdings)) {
				if (standing.points === 0) continue;
				lines.get(standing.holderId)?.push({
					id: `stocks-${company.id}`,
					label: `${railroad(company.id).short} ${RANKS[standing.rank - 1]} (${standing.count})`,
					points: standing.points,
					group: 'Shares',
				});
			}
		}
		return Object.fromEntries(lines);
	},
	projectView(state, viewerId) {
		const stocks = stocksState(state);
		const over = isGameOver(state);
		const view: StocksView = {
			taken: { ...stocks.taken },
			myShares: copyShares(stocks.holdings[viewerId] ?? []),
			shareCounts: Object.fromEntries(
				state.players.map(player => [player.id, stocks.holdings[player.id]?.length ?? 0]),
			),
		};
		if (over) {
			view.allHoldings = Object.fromEntries(
				state.players.map(player => [player.id, copyShares(stocks.holdings[player.id] ?? [])]),
			);
		}
		if (stocks.dummy) {
			view.dummy = { count: stocks.dummy.shares.length };
			if (over) {
				view.dummy.shares = copyShares(stocks.dummy.shares);
				if (stocks.dummy.revealed) view.dummy.revealed = copyShares(stocks.dummy.revealed);
			}
		}
		return view;
	},
	stateFromView(view) {
		const stocks = view.mechanics.stocks!;
		const holdings = Object.fromEntries(
			view.players.map(player => [
				player.id,
				copyShares(stocks.allHoldings?.[player.id] ?? (player.id === view.viewerId ? stocks.myShares : [])),
			]),
		);
		return {
			taken: { ...stocks.taken },
			holdings,
			...(stocks.dummy ? { dummy: { shares: copyShares(stocks.dummy.shares ?? []) } } : {}),
		};
	},
	projectEvent(event, viewerId, state) {
		if (event.type !== 'take-shares' || event.playerId === viewerId || isGameOver(state)) return undefined;
		return { type: event.type, playerId: event.playerId, turnNumber: event.turnNumber };
	},
	validateState(state) {
		const value: unknown = state.mechanics.stocks;
		if (!isRecord(value) || !hasOnlyKeys(value, ['taken', 'holdings', 'dummy'])) return 'expected { taken, holdings }';
		if (!isRecord(value.taken) || !isRecord(value.holdings)) return 'expected { taken, holdings }';
		for (const [company, count] of Object.entries(value.taken)) {
			if (!RAILROADS[company] || intIn(count, 0, RAILROADS[company]!.shares) === undefined)
				return `bad pile ${company}`;
		}
		const ids = state.players.map(player => player.id).sort();
		if (Object.keys(value.holdings).sort().join() !== ids.join()) return 'holdings must list every player';
		if (!Object.values(value.holdings).every(validShares)) return 'bad holdings';
		if (hasDummy(state) !== (value.dummy !== undefined)) return 'the dummy plays exactly in 2-player games';
		if (value.dummy !== undefined) {
			const dummy = value.dummy;
			if (!isRecord(dummy) || !hasOnlyKeys(dummy, ['shares', 'revealed']) || !validShares(dummy.shares)) {
				return 'bad dummy';
			}
			if (dummy.revealed !== undefined && !validShares(dummy.revealed)) return 'bad dummy reveal';
		}
		return undefined;
	},
	checkInvariants(state) {
		const stocks = stocksState(state);
		const problems: string[] = [];
		const all = [...Object.values(stocks.holdings).flat(), ...(stocks.dummy?.shares ?? [])];
		for (const company of Object.keys(RAILROADS)) {
			const numbers = all
				.filter(share => share.company === company)
				.map(share => share.number)
				.sort((a, b) => a - b);
			const taken = stocks.taken[company] ?? 0;
			if (numbers.length !== taken || numbers.some((number, index) => number !== index + 1)) {
				problems.push(`Share conservation failed for ${company}: ${taken} taken, held [${numbers.join(',')}]`);
			}
		}
		const revealed = stocks.dummy?.revealed ?? [];
		const dummyShares = new Set(stocks.dummy?.shares.map(share => `${share.company}#${share.number}`));
		if (revealed.some(share => !dummyShares.has(`${share.company}#${share.number}`))) {
			problems.push('The dummy revealed a share it does not hold');
		}
		return problems;
	},
	describeEvent(event) {
		if (event.type !== 'take-shares') return undefined;
		const name = (company: string) => (RAILROADS[company] ? railroad(company).short : company);
		if (!event.company) return 'took a stock share';
		const dummy = event.dummyCompany ? ` and gave the dummy a ${name(event.dummyCompany)} share` : '';
		return `took a ${name(event.company)} share${dummy}`;
	},
};
