<script lang="ts">
	import { TRAIN_CARDS, type TrainCard as Card, type TrainHand } from '@repo/game';
	import { onMount } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fly } from 'svelte/transition';
	import { CARD_LABELS } from '$lib/design/tokens';
	import TrainCard from './TrainCard.svelte';

	let {
		hand,
		cardWidth,
		incomingCard,
		reflowing = false,
		disabled = false,
		motionDuration,
		emphasis,
		hoveredCard = $bindable(),
		pinnedCard = $bindable(),
	}: {
		hand: TrainHand | undefined;
		cardWidth: number;
		// A card on its way into the hand: its slot opens before it lands.
		incomingCard?: Card;
		reflowing?: boolean;
		disabled?: boolean;
		motionDuration: number;
		// Lifts the cards a hovered route or payment would spend and dims the rest.
		emphasis: (card: Card) => 'raised' | 'dimmed' | undefined;
		hoveredCard?: Card;
		pinnedCard?: Card;
	} = $props();

	let scroller = $state<HTMLDivElement>();
	let space = $state(450);
	const colors = $derived(TRAIN_CARDS.filter(color => (hand?.[color] ?? 0) > 0 || incomingCard === color));
	// Cards overlap more as the hand grows, so the fan always fits the space beside the market.
	const margin = $derived(
		Math.max(20 - cardWidth, Math.min(-27, (space - cardWidth - 64) / Math.max(1, colors.length - 1) - cardWidth)),
	);
	const held = $derived(TRAIN_CARDS.reduce((sum, card) => sum + (hand?.[card] ?? 0), 0));

	onMount(() => {
		const measure = new ResizeObserver(([entry]) => {
			if (entry) space = entry.contentRect.width;
		});
		if (scroller) measure.observe(scroller);
		return () => measure.disconnect();
	});
</script>

<section class="hand-panel" aria-label={`Your train cards, ${held} held`}>
	<div class="hand-scroll" bind:this={scroller}>
		<div class="hand-cards" class:reflowing>
			{#each colors as card, index (card)}
				{@const state = disabled ? undefined : emphasis(card)}
				<button
					class="hand-card"
					class:raised={state === 'raised'}
					class:dimmed={state === 'dimmed'}
					class:receiving={incomingCard === card && !hand?.[card]}
					animate:flip={{ duration: motionDuration }}
					aria-pressed={pinnedCard === card}
					{disabled}
					onpointerenter={() => (hoveredCard = card)}
					onpointerleave={() => (hoveredCard = undefined)}
					onfocus={() => (hoveredCard = card)}
					onblur={() => (hoveredCard = undefined)}
					onclick={() => (pinnedCard = pinnedCard === card ? undefined : card)}
					data-hand-color={card}
					style:margin-left={index ? `${margin}px` : 0}
					style:--fan-angle={`${(index - (colors.length - 1) / 2) * Math.min(6, 26 / Math.max(1, colors.length - 1))}deg`}
					style:--fan-rise={`${Math.abs(index - (colors.length - 1) / 2) * 3}px`}
					style:z-index={index + 1}
					aria-label={`${hand?.[card] ?? 0} ${CARD_LABELS[card]} ${card === 'locomotive' ? 'cards' : 'carriage cards'}`}
					in:fly={{ y: incomingCard === card ? 0 : 18, duration: incomingCard === card ? 0 : motionDuration }}
				>
					<TrainCard color={card} count={hand?.[card]} />
				</button>
			{:else}<span class="empty-hand">No cards</span>{/each}
		</div>
	</div>
</section>

<style>
	.hand-panel {
		min-width: 0;
		position: relative;
		margin-top: -18px;
	}
	.hand-scroll {
		overflow: visible;
		padding: 40px 12px 30px;
	}
	.hand-cards {
		display: flex;
		align-items: flex-start;
		width: max-content;
		min-width: 100%;
		padding: 4px 20px 0 24px;
	}
	.hand-card {
		pointer-events: auto;
		position: relative;
		width: var(--train-card-width);
		height: calc(var(--train-card-width) / 0.7);
		flex-shrink: 0;
		margin-left: -27px;
		padding: 0;
		border: 0;
		border-radius: 7px;
		background: none;
		transform: translateY(var(--fan-rise)) rotate(var(--fan-angle));
		transform-origin: bottom center;
		filter: drop-shadow(var(--drop-card));
		transition:
			transform 220ms var(--ease-paper),
			filter 220ms;
	}
	.hand-card:first-child {
		margin-left: 0;
	}
	.hand-card.receiving {
		visibility: hidden;
	}
	.hand-cards.reflowing .hand-card {
		transition: filter 220ms;
	}
	.hand-card :global(.card-face) {
		pointer-events: none;
		transition: transform 220ms var(--ease-paper);
	}
	.hand-card:not(:disabled):hover :global(.card-face),
	.hand-card:focus-visible :global(.card-face),
	.hand-card.raised :global(.card-face) {
		transform: translateY(-18px) rotate(calc(-1 * var(--fan-angle))) scale(1.04);
	}
	.hand-card:not(:disabled):hover,
	.hand-card:focus-visible {
		filter: drop-shadow(var(--drop-card-lifted));
		z-index: var(--z-header) !important;
	}
	.hand-card.raised {
		z-index: var(--z-header) !important;
		filter: drop-shadow(var(--drop-card-lifted));
	}
	.hand-card.dimmed {
		filter: grayscale(0.9) saturate(0.2) brightness(0.7) drop-shadow(var(--drop-card));
	}
	.empty-hand {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	@media (prefers-reduced-motion: reduce) {
		.hand-card,
		.hand-card :global(.card-face) {
			transition: none;
		}
	}
</style>
