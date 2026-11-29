import type { CityId, MapId, RouteId, TicketId, TrainColor } from '../ids';
import type { Mechanic, MechanicRulesMap } from '../mechanics/types';
import type { RouteGraph } from '../route-graph';

export type { CityId, MapId, RouteId, TicketId, TrainColor } from '../ids';

export const MAP_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'black', 'white', 'gray'] as const;
export const MAP_NODE_TYPES = ['city', 'country', 'location', 'junction'] as const;
export const MAP_CLAIM_MODES = ['route', 'family-spaces', 'shared-bullet-train'] as const;
export const MAP_MECHANICS = [
	'stations',
	'tunnels',
	'ferries',
	'mountains',
	'terrain-cards',
	'passengers',
	'merchandise',
	'bridge-tolls',
	'technology',
	'stocks',
	'track-beds',
	'city-control',
	'alvin',
	'bullet-trains',
	'region-bonus',
	'country-cards',
	'ships',
	'harbors',
	'pair-routes',
	'world-wrap',
	'family-routes',
	'festival-cards',
	'express-trains',
	'province-mat',
	'card-bonuses',
	'bonus-cards',
	'mandalas',
	'team-play',
	'depots',
] as const;

export type MapColor = (typeof MAP_COLORS)[number];
export type MapMechanic = (typeof MAP_MECHANICS)[number];

export interface MapPosition {
	x: number;
	y: number;
}

export interface MapNode {
	id: string;
	name: string;
	type: (typeof MAP_NODE_TYPES)[number];
	positions: MapPosition[];
	connectivity: 'shared' | 'separate';
	region?: string;
	port?: boolean;
	capital?: boolean;
	festivalGroup?: string;
	passengers?: number;
	merchandise?: number[];
}

export type MapLink =
	| { type: 'car'; color: MapColor; mountain?: boolean }
	| { type: 'locomotive'; color: MapColor }
	| { type: 'ship'; color: MapColor }
	| { type: 'pair'; color: MapColor }
	| { type: 'wave'; color: 'gray' }
	| { type: 'track-bed' }
	| { type: 'bullet-train' };

export interface MapConnection {
	id: string;
	start: string;
	end: string;
	startPosition: number;
	endPosition: number;
	links: MapLink[];
	parallelGroup?: string;
	tunnel?: { reveal: number };
	bridgeToll?: number;
	cardBonus?: number;
	stockCompanies?: string[];
	blocks?: string[];
	claim: (typeof MAP_CLAIM_MODES)[number];
	wrap?: 'horizontal';
	points?: number;
	technologyExempt?: boolean;
	cardSubstitution?: { cards: number; replaces: 1 };
}

export interface MapParallelGroup {
	id: string;
	limits: { players: number; tracks: number }[];
}

export interface MapDefinition {
	schemaVersion: 1;
	id: string;
	name: string;
	image: { file: 'map.png'; width: number; height: number };
	players: number[];
	mechanics: MapMechanic[];
	regions: { id: string; name: string; extraRegionCountWhenComplete?: number }[];
	companies: { id: string; name: string }[];
	nodes: MapNode[];
	connections: MapConnection[];
	parallelGroups: MapParallelGroup[];
}

export interface City {
	id: CityId;
	name: string;
	type: MapNode['type'];
	positions: readonly MapPosition[];
	// Separate positions are distinct travel endpoints; see rules/README.md.
	separate: boolean;
}

export interface Route {
	id: RouteId;
	cityA: CityId;
	cityB: CityId;
	positionA: number;
	positionB: number;
	length: number;
	color: TrainColor | 'gray';
	// Printed locomotive spaces (ferries) that must be paid with locomotives.
	locomotives: number;
	parallelGroup?: string;
	spec: MapConnection;
}

export interface DestinationTicket {
	id: TicketId;
	cityA: CityId;
	cityB: CityId;
	points: number;
	long?: boolean;
}

export interface MapRules {
	trainsPerPlayer: number;
	startingHand: number;
	trainDeck: { perColor: number; locomotives: number };
	routeScores: Readonly<Record<number, number>>;
	openingTickets: { deal: number; longDeal: number; keep: number };
	ticketDraw: { deal: number; keep: number };
	longestPathBonus: number;
	globetrotterBonus: number;
	finalRoundTrains: number;
	mechanics: Partial<MechanicRulesMap>;
}

export interface Company {
	id: string;
	name: string;
}

export interface MapGimmick {
	title: string;
	text: string;
}

export interface MapInfo {
	tagline: string;
	description: string;
	gimmicks: readonly MapGimmick[];
}

export interface GameMapSpec {
	id: MapId;
	name: string;
	info: MapInfo;
	rules?: Partial<MapRules>;
	tickets: readonly DestinationTicket[];
	// Most boards value a ticket at its shortest train path; 'printed' marks boards whose cards deliberately differ.
	ticketValues?: 'shortest-path' | 'printed';
}

export interface GameMap {
	id: MapId;
	name: string;
	info: MapInfo;
	players: readonly number[];
	rules: MapRules;
	cities: readonly City[];
	routes: readonly Route[];
	tickets: readonly DestinationTicket[];
	ticketValues: 'shortest-path' | 'printed';
	// Railroads printed on routes (map.json `companies`), e.g. for stock shares.
	companies: readonly Company[];
	mechanicIds: readonly MapMechanic[];
	mechanics: readonly Mechanic[];
	graph: RouteGraph;
	city(id: CityId): City | undefined;
	route(id: RouteId): Route | undefined;
	ticket(id: TicketId): DestinationTicket | undefined;
	// Graph vertices a logical city occupies: one per separate position, otherwise the city itself.
	vertices(id: CityId): readonly string[];
	// The graph vertex of one printed position of a city.
	vertex(city: CityId, position: number): string;
	parallelLimit(group: string, players: number): number;
}
