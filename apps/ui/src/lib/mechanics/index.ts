import type {
	ClaimOptions,
	ClientCommand,
	DestinationTicket,
	GameMap,
	PlayerView,
	PublicPlayerView,
	Route,
} from '@repo/game';
import type { Component } from 'svelte';
import type { BoardLayout } from '$lib/game/board/layout';
import { MECHANIC_UI } from './registry';

export type Send = (cmd: ClientCommand) => void | boolean | Promise<void | boolean>;
// Puts the board into pick mode: only `cityIds` can be chosen. Resolves with the city, or undefined if cancelled.
export type PickCity = (cityIds: readonly string[], prompt: string) => Promise<string | undefined>;
export type ActionProps = { view: PlayerView; send: Send; disabled: boolean; pickCity: PickCity };

/*
 * UI for one mechanic. GameScreen renders each part in place, so a mechanic adds components here instead of
 * editing GameScreen, GameBoard or PlayerPlaque. Every part is optional and reads only the viewer's `PlayerView`;
 * rule questions go to the `view*` helpers of `@repo/game`.
 */
export interface MechanicUi {
	// SVG drawn on the board above routes and cities, in board coordinates.
	BoardLayer?: Component<{ view: PlayerView; layout: BoardLayout }>;
	// SVG drawn over routes and carriages but under cities, so city names stay readable.
	RouteLayer?: Component<{ view: PlayerView; layout: BoardLayout }>;
	// Routes whose claimed piece the BoardLayer draws instead of the owner's carriages; asked before and after the claim.
	drawsClaim?: (view: PlayerView, route: Route) => boolean;
	// Shown beside the payment chooser; edits the claim's `options`.
	ClaimOptions?: Component<{
		view: PlayerView;
		route: Route;
		value: ClaimOptions;
		onchange: (value: ClaimOptions) => void;
	}>;
	// Forces the payment chooser open (instead of one-click claims) so ClaimOptions can be seen.
	needsClaimChoice?: (view: PlayerView, route: Route) => boolean;
	// Floats over the board while one of this mechanic's wait frames is on top.
	PhasePanel?: Component<ActionProps>;
	// Extra turn actions in the sidebar, next to drawing tickets.
	TurnActions?: Component<ActionProps>;
	// Always shown in the sidebar below the turn actions, e.g. the viewer's private holdings.
	SidebarPanel?: Component<{ view: PlayerView }>;
	// A second card supply in the sidebar, enabled for both draws of the viewer's turn (`timing: 'draw'` commands).
	DrawPile?: Component<{ view: PlayerView; send: Send; disabled: boolean }>;
	// Small additions to each player's plaque.
	PlayerBadge?: Component<{ view: PlayerView; player: PublicPlayerView }>;
	// A mark printed on one of the viewer's held tickets, e.g. a bonus it already earns.
	TicketStamp?: Component<{ view: PlayerView; ticket: DestinationTicket }>;
	// The status line while one of this mechanic's wait frames is on top.
	describePhase?: (view: PlayerView) => string | undefined;
}

export function mechanicUis(map: GameMap): MechanicUi[] {
	return map.mechanicIds.flatMap(id => MECHANIC_UI[id] ?? []);
}
