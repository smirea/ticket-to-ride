import { expect, test } from 'bun:test';
import { chooseBotCommand } from './bots';
import { createGame, reject, step } from './engine';
import { PLAYER_COLORS, TRAIN_COLORS } from './ids';
import { GAME_MAPS } from './maps';
import { optionsFor, routePayments } from './options';
import { shortestTicketConnection, ticketNetwork } from './rules';
import type { Command, GameState } from './state';
import { viewFor } from './view';
import { viewReject, viewRoutePayments, viewShortestTicketConnection, viewTicketNetwork } from './view-helpers';

// Positions along a seeded all-bot game on every map: the opening, ticket choices, second draws, mechanic frames.
const SAMPLES = GAME_MAPS.flatMap(map => {
	const seats = Math.min(...map.players);
	let state = createGame({
		mapId: map.id,
		seed: `view-helpers-${map.id}`,
		players: Array.from({ length: seats }, (_, index) => ({
			id: `p${index + 1}`,
			name: `P${index + 1}`,
			color: PLAYER_COLORS[index]!,
			isBot: true,
		})),
	});
	const samples: GameState[] = [state];
	for (let index = 1; index <= 120; index += 1) {
		const cmd = chooseBotCommand(state);
		if (!cmd) break;
		const result = step(state, cmd);
		if (!result.ok) throw new Error(result.error);
		state = result.state;
		if (index % 11 === 0 || state.stack.at(-1)?.t === 'wait-tunnel') samples.push(state);
		if (index % 23 === 0) {
			const drawn = step(state, {
				type: 'draw-destination-tickets',
				playerId: state.players[state.currentPlayerIndex]!.id,
			});
			if (drawn.ok) samples.push(drawn.state);
		}
	}
	return samples;
});

function candidates(state: GameState, playerId: string): Command[] {
	const claims = GAME_MAPS.find(map => map.id === state.mapId)!.routes.flatMap(route =>
		(route.color === 'gray' ? TRAIN_COLORS : [route.color]).map((paymentColor): Command => ({
			type: 'claim-route',
			playerId,
			routeId: route.id,
			paymentColor,
		})),
	);
	return [
		...optionsFor(state, playerId).map(option => option.command),
		...claims,
		{ type: 'draw-train-deck', playerId },
		{ type: 'draw-destination-tickets', playerId },
		{ type: 'pass', playerId },
		...state.faceUpTrainCards.map((_, index): Command => ({ type: 'draw-face-up', playerId, index })),
		{ type: 'keep-tickets', playerId, ticketIds: [] },
	];
}

test('a viewer is told a move is legal exactly when the engine would accept it', () => {
	const mismatches: string[] = [];
	for (const state of SAMPLES) {
		for (const player of state.players) {
			const view = viewFor(state, player.id);
			for (const cmd of candidates(state, player.id)) {
				if ((viewReject(view, cmd) === null) !== (reject(state, cmd) === null)) {
					mismatches.push(`${state.mapId} turn ${state.turnNumber} ${JSON.stringify(cmd)}`);
				}
			}
		}
	}
	expect(mismatches).toEqual([]);
});

test('the payment chooser lists exactly the payments the engine accepts, extra locomotives included', () => {
	for (const state of SAMPLES) {
		for (const player of state.players) {
			const view = viewFor(state, player.id);
			for (const route of GAME_MAPS.find(map => map.id === state.mapId)!.routes) {
				for (const includeExtraLocomotives of [false, true]) {
					expect(viewRoutePayments(view, route.id, undefined, { includeExtraLocomotives })).toEqual(
						routePayments(state, player.id, route.id, undefined, { includeExtraLocomotives }),
					);
				}
			}
		}
	}
});

test('a viewer traces their tickets over the same network as the engine, stations and shared track included', () => {
	for (const state of SAMPLES) {
		for (const player of state.players) {
			const view = viewFor(state, player.id);
			expect(viewTicketNetwork(view).map(route => route.id)).toEqual(
				ticketNetwork(state, player.id).map(route => route.id),
			);
			const map = GAME_MAPS.find(candidate => candidate.id === state.mapId)!;
			for (const ticket of player.tickets.map(id => map.ticket(id)!)) {
				expect(viewShortestTicketConnection(view, ticket)).toEqual(shortestTicketConnection(state, player.id, ticket));
			}
		}
	}
});
