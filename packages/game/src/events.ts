import type { PlayerId, RouteId } from './ids';
import type { MechanicEvent } from './mechanics/types';
import { gameMap } from './rules';
import type { GameState } from './state';
import type { ProjectedGameEvent } from './view';

// Enough of a game, or of one player's view of it, to name its cities, routes and players.
export type GameNames = Pick<GameState, 'mapId'> & { players: readonly { id: PlayerId; name: string }[] };

export function cityName(state: Pick<GameState, 'mapId'>, cityId: string): string {
	const city = gameMap(state).city(cityId);
	// Printed junctions have no name; map.json calls them "Unnamed upper Congo junction" for reference.
	return city?.type === 'junction' ? city.name.replace(/^Unnamed /, '') : (city?.name ?? cityId);
}

export function routeName(state: Pick<GameState, 'mapId'>, routeId: RouteId): string {
	const route = gameMap(state).route(routeId);
	if (!route) return routeId;
	return `${cityName(state, route.cityA)}–${cityName(state, route.cityB)}`;
}

// What a player did in a mechanic event, without the player's name or a full stop.
export function describeMechanicEvent(event: MechanicEvent, state: GameNames): string | undefined {
	for (const mechanic of gameMap(state).mechanics) {
		const text = mechanic.describeEvent?.(event, state);
		if (text) return text;
	}
	return undefined;
}

export function formatGameEvent(event: ProjectedGameEvent, state: GameNames): string {
	const name = (id: PlayerId) => state.players.find(player => player.id === id)?.name ?? id;
	const player = 'playerId' in event ? name(event.playerId) : '';
	switch (event.type) {
		case 'game-started':
			return `Game started with ${event.playerCount} players.`;
		case 'keep-tickets':
			return `${player} kept ${event.count} destination ${event.count === 1 ? 'ticket' : 'tickets'}.`;
		case 'draw-destination-tickets':
			return `${player} drew ${event.count} destination tickets.`;
		case 'draw-face-up':
			return `${player} drew a face-up ${event.card} card.`;
		case 'draw-train-deck':
			return `${player} drew from the train deck.`;
		case 'claim-route':
			return `${player} claimed ${routeName(state, event.routeId)}.`;
		case 'market-reset':
			return 'Three locomotives showed in the market, so it was dealt again.';
		case 'final-round':
			return `${player} triggered the final round.`;
		case 'pass':
			return `${player} had no move and passed.`;
		case 'game-over':
			return `Game over. ${event.winnerIds.map(name).join(' and ')} ${event.winnerIds.length === 1 ? 'wins' : 'tie for the win'}.`;
		case 'note':
			return event.text;
		default:
			return `${player} ${describeMechanicEvent(event as MechanicEvent, state) ?? (event as { type: string }).type}.`;
	}
}
