<script lang="ts">
	import { viewStationsLeft, type PlayerView, type PublicPlayerView } from '@repo/game';
	import { playerColor } from '$lib/design/tokens';
	import StationIcon from './StationIcon.svelte';
	let { view, player }: { view: PlayerView; player: PublicPlayerView } = $props();
	const left = $derived(viewStationsLeft(view, player.id));
</script>

<span class="stations" aria-label={`${left} ${left === 1 ? 'station' : 'stations'} left`}>
	{#each Array(left) as _, index (index)}<StationIcon color={playerColor(player.color)} size={11} />{/each}
</span>

<style>
	.stations {
		display: inline-flex;
		gap: 1px;
	}
</style>
