<script lang="ts">
	import type { TrainCard as Card } from '@repo/game';
	import { flip } from 'svelte/animate';
	import { fly } from 'svelte/transition';
	import { CARD_LABELS } from '$lib/design/tokens';
	import type { MarketCard } from './animation-controller.svelte';
	import TrainCard from './TrainCard.svelte';

	let {
		cards,
		departingId,
		deckCount,
		canDraw,
		canDrawDeck,
		ondraw,
		motionDuration,
	}: {
		cards: readonly MarketCard[];
		departingId?: number;
		deckCount: number;
		canDraw: (card: Card, index: number) => boolean;
		canDrawDeck: boolean;
		// A face-up card by its slot, or the top of the deck.
		ondraw: (index?: number) => void;
		motionDuration: number;
	} = $props();
</script>

<section class="market" aria-label="Train card market">
	<div class="market-row">
		<div class="face-up">
			{#each cards as marketCard, index (marketCard.id)}
				<button
					class="market-card"
					class:departing={departingId === marketCard.id}
					data-market-card={marketCard.id}
					animate:flip={{ duration: motionDuration }}
					disabled={!canDraw(marketCard.color, index)}
					onclick={() => ondraw(index)}
					aria-label={`Draw ${CARD_LABELS[marketCard.color]} train card`}
					in:fly={{ x: 70, y: -16, duration: motionDuration }}
					out:fly={{ y: -70, duration: motionDuration }}><TrainCard color={marketCard.color} /></button
				>
			{/each}
		</div>
		<button
			class="blind-deck"
			data-train-deck
			disabled={!canDrawDeck}
			onclick={() => ondraw()}
			aria-label={`Draw a blind train card. ${deckCount} remain.`}
			><TrainCard back /><span class="deck-count">{deckCount}</span></button
		>
	</div>
</section>

<style>
	.market {
		justify-self: end;
		pointer-events: auto;
		position: relative;
		min-width: 0;
		padding: 10px 11px 12px;
		border: 1px solid var(--border-tray);
		border-radius: 13px;
		background: linear-gradient(110deg, var(--surface-tray), var(--surface-tray-deep));
		box-shadow: var(--shadow-tray);
		transform: rotate(0.65deg);
	}
	.market-row {
		display: flex;
		align-items: center;
		gap: 13px;
	}
	.face-up {
		display: grid;
		grid-template-columns: repeat(5, var(--train-card-width));
		flex: 1;
		min-width: 0;
		gap: 8px;
		padding: 5px;
		border-radius: 6px;
		background: var(--surface-tray-well);
		box-shadow:
			inset 0 2px 4px #0006,
			0 1px #ffffff0f;
	}
	.market-card,
	.blind-deck {
		position: relative;
		display: block;
		padding: 0;
		border: 0;
		border-radius: 7px;
		background: none;
		aspect-ratio: 0.7;
		transition:
			transform 190ms ease,
			filter 190ms ease;
	}
	.market-card {
		width: var(--train-card-width);
		height: calc(var(--train-card-width) / 0.7);
		min-width: 0;
	}
	.market-card:hover:not(:disabled) {
		transform: translateY(-9px) rotate(-2deg);
		filter: drop-shadow(0 9px 4px #0006);
	}
	.market-card:disabled {
		filter: saturate(0.78);
	}
	.market-card.departing {
		visibility: hidden;
	}
	.blind-deck {
		width: var(--train-card-width);
		flex-shrink: 0;
		transform: rotate(-3deg);
		box-shadow:
			2px -2px var(--card-back-edge),
			3px -3px var(--card-back-stripe),
			4px -5px var(--card-back-edge),
			5px -6px var(--card-back-stripe),
			6px -8px var(--card-back-edge),
			7px -9px var(--card-back-stripe),
			7px 6px 7px #07161188;
	}
	.blind-deck:hover:not(:disabled) {
		transform: translateY(-5px) rotate(-1deg);
	}
	.deck-count {
		position: absolute;
		right: -9px;
		bottom: -10px;
		display: grid;
		place-items: center;
		min-width: 24px;
		height: 24px;
		padding: 2px 5px;
		border-radius: 50%;
		background: var(--brass);
		border: 1px solid var(--brass-deep);
		color: var(--ink-brass);
		font-size: 11px;
		font-weight: 700;
		box-shadow: 0 2px 3px #0005;
	}
	@media (min-width: 1400px) {
		.market {
			padding: 12px 13px 14px;
		}
	}
	@media (max-width: 1250px) {
		.market {
			padding: 9px 10px 11px;
		}
		.face-up {
			gap: 5px;
			padding: 4px;
		}
	}
	@media (max-width: 1100px) and (orientation: portrait) {
		.market {
			padding: 9px;
		}
		.market-row {
			gap: 8px;
		}
		.face-up {
			gap: 4px;
			padding: 3px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.market-card,
		.blind-deck {
			transition: none;
		}
	}
</style>
