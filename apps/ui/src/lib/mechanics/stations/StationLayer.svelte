<script lang="ts">
	import { getGameMap, viewStationBorrowings, viewStationOwners, type PlayerView } from '@repo/game';
	import { playerColor } from '$lib/design/tokens';
	import type { BoardLayout } from '$lib/game/board/layout';
	import StationIcon from './StationIcon.svelte';
	let { view, layout }: { view: PlayerView; layout: BoardLayout } = $props();
	const map = $derived(getGameMap(view.mapId));
	const colorOf = (playerId: string) => {
		const player = view.players.find(item => item.id === playerId);
		return player ? playerColor(player.color) : 'var(--route-gray)';
	};
	const stations = $derived(
		Object.entries(viewStationOwners(view)).map(([cityId, owner]) => ({
			cityId,
			color: colorOf(owner),
			p: layout.cityPoint(map.city(cityId)!, 0),
		})),
	);
	// The borrowed routes only become final when the game ends, and only then are every player's tickets known.
	const borrowed = $derived(
		view.phase.type === 'game-over'
			? view.players.flatMap(player =>
					viewStationBorrowings(view, player.id).map(route => ({
						key: `${player.id}-${route.id}`,
						color: colorOf(player.id),
						points: Array.from({ length: 17 }, (_, i) => layout.routePoint(route, i / 16))
							.map(p => `${p.x},${p.y}`)
							.join(' '),
					})),
				)
			: [],
	);
</script>

<g class="stations" aria-hidden="true">
	{#each borrowed as line (line.key)}
		<polyline class="borrowed" points={line.points} stroke={line.color} />
	{/each}
	{#each stations as station (station.cityId)}
		<g class="station" transform={`translate(${station.p.x - 24} ${station.p.y - 11})`}>
			<StationIcon color={station.color} size={20} />
		</g>
	{/each}
</g>

<style>
	.stations {
		pointer-events: none;
	}
	.station {
		filter: drop-shadow(0 0 1.5px #fff7e4) drop-shadow(0 1px 1px #2a211880);
	}
	.borrowed {
		fill: none;
		stroke-width: 3;
		stroke-dasharray: 2 4;
		stroke-linecap: round;
		opacity: 0.9;
	}
</style>
