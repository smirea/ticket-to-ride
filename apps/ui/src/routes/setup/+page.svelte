<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import Brand from '$lib/game/Brand.svelte';
	import MapAtlas from '$lib/maps/MapAtlas.svelte';
	import MapDetails from '$lib/maps/MapDetails.svelte';
	import { hasSoloSave } from '$lib/session/solo-save';
	import { debugId, DEBUG_ID_PARAM, preserveDebugId } from '$lib/session/storage';
	import { DEFAULT_MAP_ID, findGameMap, getGameMap } from '@repo/game';
	import { onMount } from 'svelte';

	let hasSavedGame = $state(false);
	let mapId = $state(findGameMap(page.url.searchParams.get('map') ?? '')?.id ?? DEFAULT_MAP_ID);
	const map = $derived(getGameMap(mapId));
	const rivalCounts = $derived(map.players.map(players => players - 1));
	let rivals = $state(2);
	$effect(() => {
		if (!rivalCounts.includes(rivals)) rivals = Math.min(Math.max(rivals, rivalCounts[0]!), rivalCounts.at(-1)!);
	});

	function select(id: string) {
		mapId = id;
		const url = new URL(page.url);
		url.searchParams.set('map', id);
		replaceState(url, page.state);
	}

	const tabId = debugId();

	onMount(() => {
		hasSavedGame = hasSoloSave();
	});
</script>

<svelte:head>
	<title>New Game — Ticket to Travel</title>
</svelte:head>

<main>
	<nav><Brand href={preserveDebugId('/')} /><a class="back" href={preserveDebugId('/')}>← Home</a></nav>
	<div class="layout">
		<section class="atlas-panel" aria-labelledby="atlas-title">
			<p class="eyebrow">Single player</p>
			<h1 id="atlas-title">Choose your journey.</h1>
			<MapAtlas selectedId={mapId} onselect={select} />
			<form action="/game" method="get">
				<input type="hidden" name="new" value="1" />
				<input type="hidden" name="map" value={mapId} />
				{#if tabId}<input type="hidden" name={DEBUG_ID_PARAM} value={tabId} />{/if}
				<label>
					<span>Your name</span>
					<input name="name" value="You" maxlength="24" autocomplete="nickname" required />
				</label>
				<label>
					<span>Rival conductors</span>
					<select name="bots" bind:value={rivals}>
						{#each rivalCounts as count (count)}
							<option value={count}>{count} {count === 1 ? 'rival' : 'rivals'}</option>
						{/each}
					</select>
				</label>
				<button type="submit">Deal the tickets <span aria-hidden="true">→</span></button>
				{#if hasSavedGame}
					<p class="saved">
						This replaces your saved journey. <a href={preserveDebugId('/game')}>Continue it instead</a>
					</p>
				{/if}
			</form>
		</section>

		<section class="details-panel">
			<MapDetails {mapId} />
		</section>
	</div>
</main>

<style>
	main {
		min-height: 100svh;
		padding-bottom: 3rem;
		background: var(--surface-page);
		color: var(--ink-primary);
	}
	nav {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 1.2rem clamp(1.25rem, 4vw, 3.5rem);
		border-bottom: 1px solid var(--border-page);
	}
	.back {
		color: var(--ink-muted);
		font-size: 0.78rem;
		font-weight: 700;
		text-decoration: none;
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1.65fr) minmax(320px, 1fr);
		align-items: start;
		gap: clamp(1.25rem, 3vw, 2.5rem);
		width: min(96rem, calc(100% - 2.5rem));
		margin: clamp(1.25rem, 3vw, 2.5rem) auto 0;
	}
	.eyebrow {
		margin: 0 0 0.6rem;
		color: var(--action-rail-ink);
		font-size: 0.7rem;
		font-weight: 800;
		letter-spacing: 0.15em;
		text-transform: uppercase;
	}
	h1 {
		margin: 0 0 1.25rem;
		font: 400 clamp(2.2rem, 3.6vw, 3.4rem) / 1.02 var(--font-serif);
		letter-spacing: -0.04em;
	}
	.details-panel {
		display: grid;
		padding: clamp(1.25rem, 2.4vw, 2rem);
		border: 1px solid var(--border-paper);
		border-radius: 0.6rem;
		background: var(--surface-paper);
		box-shadow: var(--shadow-print);
	}
	form {
		display: grid;
		grid-template-columns: 1fr 1fr auto;
		align-items: end;
		gap: 1rem;
		margin-top: 1.5rem;
	}
	label {
		display: grid;
		gap: 0.45rem;
	}
	label > span {
		color: var(--ink-muted);
		font-size: 0.68rem;
		font-weight: 800;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	input,
	select {
		width: 100%;
		min-height: 44px;
		border: 1px solid var(--border-field);
		border-radius: 0.35rem;
		padding: 0.7rem 0.85rem;
		background: var(--surface-field);
		color: var(--ink-primary);
		font: inherit;
	}
	input:focus,
	select:focus {
		outline: 2px solid var(--signal-focus);
		outline-offset: 2px;
	}
	button {
		display: flex;
		gap: 2rem;
		align-items: center;
		justify-content: space-between;
		min-height: 48px;
		border: 0;
		border-radius: 0.4rem;
		padding: 1rem;
		background: var(--action-rail);
		color: var(--ink-on-dark);
		font-weight: 750;
		cursor: pointer;
		transition:
			transform 180ms ease,
			box-shadow 180ms ease;
	}
	button:hover {
		transform: translateY(-2px);
		box-shadow: var(--shadow-lifted);
	}
	.saved {
		grid-column: 1 / -1;
		margin: 0;
		color: var(--ink-muted);
		font-size: 0.78rem;
		text-align: center;
	}
	.saved a {
		color: var(--action-rail-ink);
		font-weight: 700;
	}
	@media (max-width: 1100px) and (orientation: portrait), (max-width: 760px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 760px) {
		form {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		button {
			transition: none;
		}
	}
</style>
