import {
	gameMap,
	isTrainColor,
	reject,
	topFrame,
	validateCommand,
	type ClaimOptions,
	type Command,
	type GameState,
	type PlayerId,
} from '@repo/game';

export type ParseResult = { ok: true; command: Command } | { ok: false; error: string };

export const COMMAND_HELP = [
	'keep <t1,t2,...> | keep all      keep opening or drawn destination tickets',
	'draw deck | draw <0-4>           draw from the train deck or the face-up market',
	'tickets                          draw destination tickets',
	'claim <route> [color] [locos] [--stock <railroad>] [--dummy <railroad>] [--double [locos]]',
	'station <city> <color> [locos]   build a station (Europe)',
	'tunnel pay [locos] | tunnel abandon',
	'terrain deck | terrain <0-1>     draw a terrain card (The Heart of Africa)',
	'pass                             only when nothing else is legal',
	'raw <json>                       any engine command, e.g. raw {"type":"draw-train-deck"}',
].join('\n');

const fail = (error: string): ParseResult => ({ ok: false, error });

function count(token: string | undefined, what: string): number | string {
	if (token === undefined || !/^\d+$/.test(token)) return `${what} must be a whole number, got '${token ?? ''}'.`;
	return Number(token);
}

function finish(state: GameState, playerId: PlayerId, raw: Record<string, unknown>): ParseResult {
	try {
		return { ok: true, command: validateCommand(state.mapId, playerId, raw) };
	} catch (error) {
		return fail((error as Error).message);
	}
}

// The fewest locomotives in [0, max] that make `build(n)` legal, so a short expression picks the cheapest payment.
function cheapest(state: GameState, build: (locomotives: number) => Command, max: number): number {
	for (let locomotives = 0; locomotives <= max; locomotives += 1) {
		if (reject(state, build(locomotives)) === null) return locomotives;
	}
	return 0;
}

function suggestions(ids: readonly string[], needle: string): string {
	const parts = needle.toLowerCase().split(/[-_]/).filter(Boolean);
	const close = ids.filter(id => parts.every(part => id.includes(part))).slice(0, 6);
	return close.length ? ` Did you mean: ${close.join(', ')}?` : '';
}

function parseKeep(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const top = topFrame(state);
	const type = top?.t === 'wait-ticket-selection' ? 'keep-tickets' : 'keep-opening-tickets';
	const offer =
		top?.t === 'wait-ticket-selection'
			? top.playerId === playerId
				? top.ticketIds
				: []
			: (state.openingTicketOffers[playerId] ?? []);
	const ticketIds =
		args.length === 1 && args[0] === 'all'
			? [...offer]
			: args
					.join(',')
					.split(',')
					.map(id => id.trim())
					.filter(Boolean);
	if (ticketIds.length === 0) return fail('keep needs ticket ids, e.g. keep a-b,c-d (or keep all).');
	return finish(state, playerId, { type, ticketIds });
}

function parseDraw(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const [first, second] = args;
	if (first === 'deck') return finish(state, playerId, { type: 'draw-train-deck' });
	if (first === 'tickets') return finish(state, playerId, { type: 'draw-destination-tickets' });
	const indexToken = first === 'face-up' || first === 'faceup' || first === 'market' ? second : first;
	const index = count(indexToken, 'The face-up index');
	if (typeof index === 'string') return fail(`draw deck or draw <0-4>: ${index}`);
	return finish(state, playerId, { type: 'draw-face-up', index });
}

function parseClaim(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const map = gameMap(state);
	const positional: string[] = [];
	const options: ClaimOptions = {};
	let double: number | 'cheapest' | undefined;
	for (let index = 0; index < args.length; index += 1) {
		const token = args[index]!;
		if (token === '--stock' || token === '--dummy') {
			const company = args[++index];
			if (!company || company.startsWith('--')) return fail(`${token} needs a railroad id.`);
			if (!map.companies.some(candidate => candidate.id === company)) {
				return fail(
					`Unknown railroad '${company}'.${suggestions(
						map.companies.map(item => item.id),
						company,
					)}`,
				);
			}
			if (token === '--stock') options.stockCompany = company;
			else options.dummyCompany = company;
		} else if (token === '--double') {
			const next = args[index + 1];
			if (next !== undefined && /^\d+$/.test(next)) {
				double = Number(next);
				index += 1;
			} else double = 'cheapest';
		} else if (token.startsWith('--')) {
			return fail(`Unknown claim flag '${token}'.`);
		} else positional.push(token);
	}
	const [routeId, colorToken, locomotiveToken, extra] = positional;
	if (!routeId) return fail('claim needs a route id, e.g. claim denver-omaha-red red.');
	if (extra !== undefined) return fail(`Unexpected '${extra}' after the locomotive count.`);
	const route = map.route(routeId);
	if (!route)
		return fail(
			`Unknown route '${routeId}'.${suggestions(
				map.routes.map(item => item.id),
				routeId,
			)}`,
		);
	const paymentColor = colorToken ?? (route.color === 'gray' ? undefined : route.color);
	if (!paymentColor) return fail(`${routeId} is gray: name the color to pay with.`);
	if (!isTrainColor(paymentColor)) return fail(`'${paymentColor}' is not a train color.`);
	const raw: Record<string, unknown> = { type: 'claim-route', routeId, paymentColor };
	if (locomotiveToken !== undefined) {
		const locomotives = count(locomotiveToken, 'The locomotive count');
		if (typeof locomotives === 'string') return fail(locomotives);
		raw.locomotives = locomotives;
	}
	if (double !== undefined) {
		options.terrain = {
			locomotives:
				double === 'cheapest'
					? cheapest(
							state,
							locomotives =>
								({
									...raw,
									playerId,
									options: { ...options, terrain: { locomotives } },
								}) as Command,
							8,
						)
					: double,
		};
	}
	if (Object.keys(options).length) raw.options = options;
	return finish(state, playerId, raw);
}

function parseStation(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const [cityId, paymentColor, locomotiveToken] = args;
	if (!cityId || !paymentColor) return fail('station needs a city and a color, e.g. station wien red.');
	const map = gameMap(state);
	if (!map.city(cityId))
		return fail(
			`Unknown city '${cityId}'.${suggestions(
				map.cities.map(city => city.id),
				cityId,
			)}`,
		);
	if (!isTrainColor(paymentColor)) return fail(`'${paymentColor}' is not a train color.`);
	const base = { type: 'build-station', cityId, paymentColor } as const;
	let locomotives: number;
	if (locomotiveToken === undefined) {
		locomotives = cheapest(state, n => ({ ...base, playerId, locomotives: n }) as Command, 16);
	} else {
		const parsed = count(locomotiveToken, 'The locomotive count');
		if (typeof parsed === 'string') return fail(parsed);
		locomotives = parsed;
	}
	return finish(state, playerId, { ...base, locomotives });
}

function parseTunnel(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const [action, locomotiveToken] = args;
	if (action === 'abandon') return finish(state, playerId, { type: 'abandon-tunnel' });
	if (action !== 'pay') return fail('tunnel pay [locos] or tunnel abandon.');
	if (locomotiveToken === undefined) {
		const locomotives = cheapest(state, n => ({ type: 'pay-tunnel', playerId, locomotives: n }) as Command, 16);
		return finish(state, playerId, { type: 'pay-tunnel', locomotives });
	}
	const locomotives = count(locomotiveToken, 'The locomotive count');
	if (typeof locomotives === 'string') return fail(locomotives);
	return finish(state, playerId, { type: 'pay-tunnel', locomotives });
}

function parseTerrain(state: GameState, playerId: PlayerId, args: string[]): ParseResult {
	const [target] = args;
	if (target === 'deck') return finish(state, playerId, { type: 'draw-terrain-card' });
	const index = count(target, 'The terrain card index');
	if (typeof index === 'string') return fail(`terrain deck or terrain <0-1>: ${index}`);
	return finish(state, playerId, { type: 'draw-terrain-card', index });
}

function parseRaw(state: GameState, playerId: PlayerId, json: string): ParseResult {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch (error) {
		return fail(`raw needs a JSON command: ${(error as Error).message}`);
	}
	try {
		return { ok: true, command: validateCommand(state.mapId, playerId, raw) };
	} catch (error) {
		return fail((error as Error).message);
	}
}

/**
 * Parses a compact command expression for `playerId`. Parsing checks syntax, ids and field shapes only: whether the
 * move is legal right now is `reject`'s call when the command runs.
 */
export function parseCommandExpr(state: GameState, playerId: PlayerId, expr: string): ParseResult {
	const text = expr.trim();
	if (!text) return fail('Empty command.');
	if (text.startsWith('{')) return parseRaw(state, playerId, text);
	const rawMatch = /^raw[\s:]+([\s\S]*)$/.exec(text);
	if (rawMatch) return parseRaw(state, playerId, rawMatch[1]!);
	// `draw:face-up:2` and `draw face-up 2` are the same expression; flags keep their own token.
	const tokens = text
		.split(/\s+/)
		.flatMap(token => (token.startsWith('--') ? [token] : token.split(':')))
		.filter(Boolean);
	const [verb, ...args] = tokens;
	switch (verb!.toLowerCase()) {
		case 'keep':
			return parseKeep(state, playerId, args);
		case 'draw':
			return parseDraw(state, playerId, args);
		case 'tickets':
			return args.length
				? fail('tickets takes no arguments.')
				: finish(state, playerId, { type: 'draw-destination-tickets' });
		case 'claim':
			return parseClaim(state, playerId, args);
		case 'station':
			return parseStation(state, playerId, args);
		case 'tunnel':
			return parseTunnel(state, playerId, args);
		case 'terrain':
			return parseTerrain(state, playerId, args);
		case 'pass':
			return args.length ? fail('pass takes no arguments.') : finish(state, playerId, { type: 'pass' });
		default:
			return fail(`Unknown command '${verb}'. Commands:\n${COMMAND_HELP}`);
	}
}

/** The compact expression that `parseCommandExpr` turns back into `cmd`. */
export function formatCommandExpr(cmd: Command): string {
	switch (cmd.type) {
		case 'keep-opening-tickets':
		case 'keep-tickets':
			return `keep ${cmd.ticketIds.join(',')}`;
		case 'draw-train-deck':
			return 'draw deck';
		case 'draw-face-up':
			return `draw ${cmd.index}`;
		case 'draw-destination-tickets':
			return 'tickets';
		case 'pass':
			return 'pass';
		case 'claim-route': {
			const parts = ['claim', cmd.routeId, cmd.paymentColor];
			if (cmd.locomotives !== undefined) parts.push(String(cmd.locomotives));
			if (cmd.options?.stockCompany) parts.push('--stock', cmd.options.stockCompany);
			if (cmd.options?.dummyCompany) parts.push('--dummy', cmd.options.dummyCompany);
			if (cmd.options?.terrain) parts.push('--double', String(cmd.options.terrain.locomotives));
			return parts.join(' ');
		}
		case 'build-station':
			return `station ${cmd.cityId} ${cmd.paymentColor} ${cmd.locomotives}`;
		case 'pay-tunnel':
			return `tunnel pay ${cmd.locomotives}`;
		case 'abandon-tunnel':
			return 'tunnel abandon';
		case 'draw-terrain-card':
			return cmd.index === undefined ? 'terrain deck' : `terrain ${cmd.index}`;
		default: {
			const { playerId: _, ...rest } = cmd as Command;
			return `raw ${JSON.stringify(rest)}`;
		}
	}
}
