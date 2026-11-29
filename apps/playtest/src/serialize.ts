import {
	RAILROADS,
	TRAIN_CARDS,
	findRoutePath,
	formatGameEvent,
	getGameMap,
	openingTicketMinimum,
	type GameMap,
	type GameState,
	type OptionCategory,
	type OptionItem,
	type PlayerId,
	type PlayerView,
	type ProjectedGameEvent,
	type Route,
	type TicketId,
	type TrainCard,
} from '@repo/game';
import { formatCommandExpr } from './commands';

export interface ChatMessage {
	seq: number;
	playerId: PlayerId;
	text: string;
	turnNumber: number;
}

export interface PacketTicket {
	id: TicketId;
	from: string;
	to: string;
	points: number;
	done: boolean;
	// Fewest trains still to place on open routes to connect it; null once done or when it is cut off.
	trainsNeeded: number | null;
}

export interface PacketPlayer {
	id: PlayerId;
	name: string;
	color: string;
	bot: boolean;
	score: number;
	trains: number;
	handCount: number;
	ticketCount: number;
	completedTickets: number;
	badges: string[];
	// Every ticket, once the game is over.
	revealedTickets?: TicketId[];
}

export interface PacketCommand {
	expr: string;
	label: string;
	category: OptionCategory;
}

export interface StatePacket {
	mapId: string;
	mapName: string;
	viewerId: PlayerId | null;
	turnNumber: number;
	phase: string;
	toAct: PlayerId[];
	yourMove: boolean;
	currentPlayerId: PlayerId;
	trainDeck: number;
	trainDiscard: number;
	destinationDeck: number;
	market: TrainCard[];
	players: PacketPlayer[];
	hand: Partial<Record<TrainCard, number>> | null;
	tickets: PacketTicket[];
	offer: { kind: 'opening' | 'drawn'; minimum: number; tickets: PacketTicket[] } | null;
	mechanics: string[];
	finalRound: string | null;
	results: string[] | null;
	events: string[];
	chat: ChatMessage[];
	commands: PacketCommand[];
}

function names(view: PlayerView): Pick<GameState, 'mapId' | 'players'> {
	// formatGameEvent reads only ids and names, which the public player views carry.
	return { mapId: view.mapId, players: view.players as unknown as GameState['players'] };
}

function playerName(view: PlayerView, playerId: PlayerId): string {
	return view.players.find(player => player.id === playerId)?.name ?? playerId;
}

function cityName(map: GameMap, cityId: string): string {
	return map.city(cityId)?.name ?? cityId;
}

function trainsNeeded(view: PlayerView, map: GameMap, cityA: string, cityB: string): number | null {
	const viewerId = view.viewerId;
	const path = findRoutePath(map.graph, map.vertices(cityA), map.vertices(cityB), route => {
		const owner = view.claimedRoutes[route.id];
		if (owner === undefined) return route.length;
		return owner === viewerId ? 0 : undefined;
	});
	return path ? path.cost : null;
}

function packetTicket(view: PlayerView, map: GameMap, ticketId: TicketId, done: boolean): PacketTicket {
	const ticket = map.ticket(ticketId);
	if (!ticket) return { id: ticketId, from: '?', to: '?', points: 0, done, trainsNeeded: null };
	return {
		id: ticketId,
		from: cityName(map, ticket.cityA),
		to: cityName(map, ticket.cityB),
		points: ticket.points,
		done,
		trainsNeeded: done ? null : trainsNeeded(view, map, ticket.cityA, ticket.cityB),
	};
}

function badges(view: PlayerView, map: GameMap, playerId: PlayerId): string[] {
	const out: string[] = [];
	const { stations, stocks, 'terrain-cards': terrain, 'bullet-trains': bullets } = view.mechanics;
	if (stations) {
		const built = Object.values(stations.cities).filter(owner => owner === playerId).length;
		out.push(`stations ${built}/${map.rules.mechanics.stations?.costs.length ?? '?'}`);
	}
	if (stocks) out.push(`shares ${stocks.shareCounts[playerId] ?? 0}`);
	if (terrain) {
		const held = terrain.held[playerId];
		if (held) out.push(`terrain D${held.desert} J${held.jungle} M${held.mountain}`);
	}
	if (bullets) out.push(`bullet ${bullets.progress[playerId] ?? 0}`);
	return out;
}

function mechanicLines(view: PlayerView): string[] {
	const out: string[] = [];
	const { stocks, 'terrain-cards': terrain, 'bullet-trains': bullets } = view.mechanics;
	if (stocks) {
		const short = (company: string) => RAILROADS[company]?.short ?? company;
		const mine = stocks.myShares.map(share => `${short(share.company)}#${share.number}`);
		out.push(`Your shares: ${mine.length ? mine.join(', ') : 'none'}`);
		if (stocks.dummy) out.push(`Dummy shareholder: ${stocks.dummy.count} shares`);
	}
	if (terrain) {
		out.push(
			`Terrain: face-up ${terrain.faceUp.map((card, index) => `[${index}] ${card}`).join('  ') || 'none'}; deck ${terrain.deckCount}, discard ${terrain.discardCount}`,
		);
	}
	if (bullets) out.push(`Bullet trains in supply: ${bullets.supply}`);
	if (view.phase.type === 'mechanic') {
		const frame = view.phase.frame;
		if (frame.t === 'wait-tunnel') {
			out.push(
				`Tunnel ${frame.claim.routeId}: revealed ${frame.revealed.join(', ') || 'nothing'}; ${frame.extra} extra ${frame.payment.cars > 0 ? `${frame.payment.color} or locomotive` : 'locomotive'} cards due`,
			);
		} else out.push(`Pending: ${JSON.stringify(frame)}`);
	}
	return out;
}

function describePhase(view: PlayerView): string {
	const phase = view.phase;
	switch (phase.type) {
		case 'opening-tickets':
			return 'opening tickets';
		case 'turn':
			return phase.drawsTaken === 1 ? 'turn (second draw)' : 'turn';
		case 'ticket-selection':
			return `ticket selection (${phase.playerId}: ${phase.ticketOfferCount} offered, keep at least ${phase.minimum})`;
		case 'mechanic':
			return phase.frame.t;
		case 'game-over':
			return `game over (winner: ${phase.winnerIds.map(id => playerName(view, id)).join(', ')})`;
	}
}

function toAct(view: PlayerView): PlayerId[] {
	if (view.phase.type === 'game-over') return [];
	if (view.phase.type === 'opening-tickets') return [...view.openingPendingPlayerIds];
	return [view.currentPlayerId];
}

function formatEvent(view: PlayerView, event: ProjectedGameEvent): string {
	const turn = 'turnNumber' in event ? `t${event.turnNumber} ` : '';
	return `${turn}${formatGameEvent(event, names(view))}`;
}

/** The state packet `viewerId` may see, built only from their `PlayerView` and their legal options. */
export function buildStatePacket(
	view: PlayerView,
	options: readonly OptionItem[],
	deltaEvents: readonly ProjectedGameEvent[],
	chat: readonly ChatMessage[],
): StatePacket {
	const map = getGameMap(view.mapId);
	const self = view.self;
	const completed = new Set(self?.completedTickets ?? []);
	const offerIds = self?.ticketOffer ?? self?.openingOffer ?? null;
	const ticketPhase = view.phase.type === 'ticket-selection' ? view.phase : null;
	const acting = toAct(view);
	return {
		mapId: view.mapId,
		mapName: map.name,
		viewerId: view.viewerId,
		turnNumber: view.turnNumber,
		phase: describePhase(view),
		toAct: acting,
		yourMove: view.viewerId !== null && acting.includes(view.viewerId),
		currentPlayerId: view.currentPlayerId,
		trainDeck: view.trainDeckCount,
		trainDiscard: view.trainDiscardCount,
		destinationDeck: view.destinationDeckCount,
		market: [...view.faceUpTrainCards],
		players: view.players.map(player => ({
			id: player.id,
			name: player.name,
			color: player.color,
			bot: player.isBot,
			score: player.score,
			trains: player.trains,
			handCount: player.handCount,
			ticketCount: player.ticketCount,
			completedTickets: player.completedTicketCount,
			badges: badges(view, map, player.id),
			...(player.tickets ? { revealedTickets: [...player.tickets] } : {}),
		})),
		hand: self
			? Object.fromEntries(TRAIN_CARDS.filter(card => self.hand[card] > 0).map(card => [card, self.hand[card]]))
			: null,
		tickets: (self?.tickets ?? []).map(id => packetTicket(view, map, id, completed.has(id))),
		offer: offerIds
			? {
					kind: self?.ticketOffer ? 'drawn' : 'opening',
					minimum: self?.ticketOffer
						? (ticketPhase?.minimum ?? 1)
						: openingTicketMinimum({ mapId: view.mapId }, offerIds),
					tickets: offerIds.map(id => packetTicket(view, map, id, false)),
				}
			: null,
		mechanics: mechanicLines(view),
		finalRound: view.finalRound
			? `triggered by ${playerName(view, view.finalRound.triggeredBy)}, ${view.finalRound.turnsRemaining} turns left`
			: null,
		results: view.finalResults
			? view.finalResults.map(result => {
					const bonuses = result.bonuses.map(line => `${line.label} ${line.points}`);
					const parts = [
						`routes ${result.routePoints}`,
						`tickets ${result.ticketPoints} (${result.completedTickets} done)`,
						`longest ${result.longestPath}${result.longestRouteBonus ? ` +${result.longestRouteBonus}` : ''}`,
						...bonuses,
					];
					return `${result.rank}. ${playerName(view, result.playerId)} (${result.playerId}) ${result.finalScore}: ${parts.join(', ')}`;
				})
			: null,
		events: deltaEvents.map(event => formatEvent(view, event)),
		chat: [...chat],
		commands: options.map(option => ({
			expr: formatCommandExpr(option.command),
			label: option.label,
			category: option.category,
		})),
	};
}

function formatTicket(ticket: PacketTicket): string {
	const status = ticket.done ? '✓' : ticket.trainsNeeded === null ? '✗ cut off' : `needs ${ticket.trainsNeeded}`;
	return `${ticket.id} (${ticket.from}–${ticket.to}, ${ticket.points} pts) ${status}`;
}

function range(values: readonly number[]): string {
	const min = Math.min(...values);
	const max = Math.max(...values);
	return max > min ? `${min}-${max}` : String(min);
}

/*
 * Hundreds of legal options differ only in payment color, extra locomotives or a station's city, so the text packet
 * folds them: one line per claimable route (its colors with their locomotive counts) and one summary per mechanic
 * move. The JSON packet keeps every expression.
 */
function compactCommands(map: GameMap, commands: readonly PacketCommand[]): string[] {
	const simple: string[] = [];
	const claims = new Map<string, { routeId: string; flags: string; colors: Map<string, number[]> }>();
	const keeps: string[] = [];
	const mechanic = new Map<string, string[]>();
	for (const command of commands) {
		if (command.category === 'claim') {
			const [, routeId, color, locomotives, ...flags] = command.expr.split(' ');
			const key = `${routeId} ${flags.join(' ')}`;
			const entry = claims.get(key) ?? { routeId: routeId!, flags: flags.join(' '), colors: new Map() };
			entry.colors.set(color!, [...(entry.colors.get(color!) ?? []), Number(locomotives)]);
			claims.set(key, entry);
		} else if (command.expr.startsWith('keep ')) keeps.push(command.expr);
		else if (command.category === 'mechanic') {
			const verb = command.expr.split(' ')[0]!;
			mechanic.set(verb, [...(mechanic.get(verb) ?? []), command.expr]);
		} else simple.push(command.expr);
	}
	const lines: string[] = [];
	if (keeps.length) {
		lines.push(`keep <ids>  (${keeps.length} legal choices, e.g. ${keeps[0]} | ${keeps.at(-1)} | keep all)`);
	}
	if (simple.length) lines.push(simple.join(' | '));
	for (const [verb, exprs] of mechanic) {
		if (exprs.length <= 6) lines.push(exprs.join(' | '));
		else {
			const targets = new Set(exprs.map(expr => expr.split(' ')[1]));
			lines.push(`${verb} …  (${exprs.length} options over ${targets.size} targets, e.g. ${exprs[0]})`);
		}
	}
	for (const { routeId, flags, colors } of claims.values()) {
		const route = map.route(routeId);
		const payments = [...colors].map(([color, locomotives]) => `${color} ${range(locomotives)}`).join(', ');
		const about = route
			? `${cityName(map, route.cityA)}–${cityName(map, route.cityB)} ${route.length}${route.spec.tunnel ? ' tunnel' : ''}`
			: '';
		lines.push(`claim ${routeId} <color> <locos>${flags ? ` ${flags}` : ''}  ${payments}  (${about})`);
	}
	return lines;
}

/** Renders a state packet as low-token text for a terminal or an agent. */
export function formatStatePacket(packet: StatePacket): string {
	const out: string[] = [];
	const who = packet.viewerId ?? 'spectator';
	out.push(
		`${packet.mapName} · turn ${packet.turnNumber} · ${packet.phase} · to act: ${packet.toAct.join(', ') || 'nobody'}${packet.yourMove ? ' (YOU)' : ''} · you are ${who}`,
	);
	out.push(
		`Decks: train ${packet.trainDeck}, discard ${packet.trainDiscard}, destinations ${packet.destinationDeck}${packet.finalRound ? ` · FINAL ROUND ${packet.finalRound}` : ''}`,
	);
	out.push(`Market: ${packet.market.map((card, index) => `[${index}] ${card}`).join('  ') || 'empty'}`);
	out.push('Players:');
	for (const player of packet.players) {
		const marker = player.id === packet.currentPlayerId ? '→' : ' ';
		const extras = player.badges.length ? `  ${player.badges.join('  ')}` : '';
		out.push(
			`${marker} ${player.id} ${player.name}${player.bot ? ' [bot]' : ''} (${player.color})  score ${player.score}  trains ${player.trains}  hand ${player.handCount}  tickets ${player.ticketCount} (${player.completedTickets} done)${extras}`,
		);
	}
	if (packet.hand) {
		const cards = Object.entries(packet.hand).map(([card, count]) => `${card} ${count}`);
		const total = Object.values(packet.hand).reduce((sum, count) => sum + (count ?? 0), 0);
		out.push(`Your hand (${total}): ${cards.join(', ') || 'empty'}`);
	}
	if (packet.tickets.length) {
		out.push('Your tickets:');
		for (const ticket of packet.tickets) out.push(`  ${formatTicket(ticket)}`);
	}
	if (packet.offer) {
		out.push(`Ticket offer (${packet.offer.kind}, keep at least ${packet.offer.minimum}):`);
		for (const ticket of packet.offer.tickets) out.push(`  ${formatTicket(ticket)}`);
	}
	out.push(...packet.mechanics);
	if (packet.results) {
		out.push('Final standings:');
		for (const line of packet.results) out.push(`  ${line}`);
		for (const player of packet.players) {
			if (player.revealedTickets) out.push(`  ${player.id} tickets: ${player.revealedTickets.join(', ') || 'none'}`);
		}
	}
	if (packet.events.length) {
		out.push(`Since your last look (${packet.events.length}):`);
		for (const line of packet.events.slice(-40)) out.push(`  ${line}`);
	}
	if (packet.chat.length) {
		out.push('Chat:');
		for (const message of packet.chat) out.push(`  [t${message.turnNumber}] ${message.playerId}: ${message.text}`);
	}
	if (packet.commands.length) {
		out.push(`Your legal commands (${packet.commands.length}):`);
		for (const line of compactCommands(getGameMap(packet.mapId), packet.commands)) out.push(`  ${line}`);
	} else if (packet.yourMove) out.push('No legal commands.');
	return out.join('\n');
}

export function renderStatePacket(
	view: PlayerView,
	options: readonly OptionItem[],
	deltaEvents: readonly ProjectedGameEvent[],
	chat: readonly ChatMessage[],
): string {
	return formatStatePacket(buildStatePacket(view, options, deltaEvents, chat));
}

function routeLine(view: PlayerView, map: GameMap, route: Route): string {
	const owner = view.claimedRoutes[route.id];
	const traits = [
		`${route.length} ${route.color}`,
		route.locomotives ? `ferry ${route.locomotives}` : '',
		route.spec.tunnel ? 'tunnel' : '',
		route.spec.claim === 'shared-bullet-train' ? 'bullet' : '',
		route.spec.stockCompanies?.length
			? `stock ${route.spec.stockCompanies.map(id => RAILROADS[id]?.short ?? id).join('/')}`
			: '',
		route.parallelGroup ? `double` : '',
		owner ? `owner ${owner}` : '',
	].filter(Boolean);
	return `${route.id}  ${cityName(map, route.cityA)}–${cityName(map, route.cityB)}  ${traits.join(', ')}`;
}

/**
 * Routes matching `filter`: `open`, `claimed`, `mine`, a player id, or text found in the route id or a city name.
 */
export function renderRoutes(view: PlayerView, filter?: string): string {
	const map = getGameMap(view.mapId);
	const needle = filter?.trim().toLowerCase();
	const playerIds = new Set(view.players.map(player => player.id));
	const routes = map.routes.filter(route => {
		const owner = view.claimedRoutes[route.id];
		if (!needle) return true;
		if (needle === 'open') return owner === undefined;
		if (needle === 'claimed') return owner !== undefined;
		if (needle === 'mine') return owner !== undefined && owner === view.viewerId;
		if (playerIds.has(needle)) return owner === needle;
		const text = `${route.id} ${cityName(map, route.cityA)} ${cityName(map, route.cityB)}`.toLowerCase();
		return text.includes(needle);
	});
	if (!routes.length) return `No routes match '${filter ?? ''}'.`;
	return [`${routes.length} routes:`, ...routes.map(route => `  ${routeLine(view, map, route)}`)].join('\n');
}

/** Claimed routes by player plus each mechanic's public board state. */
export function renderBoard(view: PlayerView): string {
	const map = getGameMap(view.mapId);
	const out: string[] = [`${map.name}: ${Object.keys(view.claimedRoutes).length}/${map.routes.length} routes claimed`];
	for (const player of view.players) {
		const owned = map.routes.filter(route => view.claimedRoutes[route.id] === player.id);
		const trains = owned.reduce((sum, route) => sum + route.length, 0);
		out.push(`${player.id} ${player.name} (${player.color}): ${owned.length} routes, ${trains} spaces`);
		for (const route of owned)
			out.push(`  ${route.id}  ${cityName(map, route.cityA)}–${cityName(map, route.cityB)} (${route.length})`);
	}
	const { stations, stocks, 'bullet-trains': bullets } = view.mechanics;
	if (stations) {
		const entries = Object.entries(stations.cities);
		out.push(
			`Stations: ${entries.length ? entries.map(([cityId, owner]) => `${cityName(map, cityId)} (${owner})`).join(', ') : 'none'}`,
		);
	}
	if (stocks) {
		out.push(
			`Shares taken: ${
				Object.entries(stocks.taken)
					.map(
						([company, taken]) =>
							`${RAILROADS[company]?.short ?? company} ${taken}/${RAILROADS[company]?.shares ?? '?'}`,
					)
					.join(', ') || 'none'
			}`,
		);
	}
	if (bullets) {
		out.push(`Bullet track: ${bullets.routes.length ? bullets.routes.join(', ') : 'empty'} (supply ${bullets.supply})`);
	}
	out.push(...mechanicLines(view).filter(line => !line.startsWith('Your shares')));
	return out.join('\n');
}

/** The last `count` journal entries the viewer may see. */
export function renderLog(view: PlayerView, count = 30): string {
	const events = view.events.slice(-count);
	return [
		`Log (last ${events.length} of ${view.events.length}):`,
		...events.map(event => `  ${formatEvent(view, event)}`),
	].join('\n');
}
