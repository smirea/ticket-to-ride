export const TRAIN_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'black', 'white'] as const;
export const TRAIN_CARDS = [...TRAIN_COLORS, 'locomotive'] as const;
export const PLAYER_COLORS = ['red', 'blue', 'green', 'yellow', 'black'] as const;

export type TrainColor = (typeof TRAIN_COLORS)[number];
export type TrainCard = (typeof TRAIN_CARDS)[number];
export type PlayerColor = (typeof PLAYER_COLORS)[number];
export type PlayerId = string;
export type CityId = string;
export type RouteId = string;
export type TicketId = string;
export type MapId = string;
export type TrainHand = Record<TrainCard, number>;

export function emptyHand(): TrainHand {
	return Object.fromEntries(TRAIN_CARDS.map(card => [card, 0])) as TrainHand;
}

export function isTrainColor(value: unknown): value is TrainColor {
	return typeof value === 'string' && (TRAIN_COLORS as readonly string[]).includes(value);
}

export function isTrainCard(value: unknown): value is TrainCard {
	return typeof value === 'string' && (TRAIN_CARDS as readonly string[]).includes(value);
}

export function isPlayerColor(value: unknown): value is PlayerColor {
	return typeof value === 'string' && (PLAYER_COLORS as readonly string[]).includes(value);
}
