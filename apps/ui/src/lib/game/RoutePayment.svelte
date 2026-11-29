<script lang="ts">
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import { scale } from 'svelte/transition';
	import XIcon from 'phosphor-svelte/lib/XIcon';
	import MinusIcon from 'phosphor-svelte/lib/MinusIcon';
	import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
	import {
		TRAIN_COLORS,
		viewClaimScore,
		viewRoutePayments,
		type ClaimOptions,
		type PlayerView,
		type Route,
		type RoutePayment,
	} from '@repo/game';
	import { routeColor } from '$lib/design/tokens';
	import TrainPieceIcon from './TrainPieceIcon.svelte';
	import PointsSeal from './PointsSeal.svelte';
	let {
		view,
		route,
		claimOptions = {},
		startWithExtra = false,
		reduceMotion,
		onchoose,
		onclose,
		onpreview,
		extras,
	}: {
		view: PlayerView;
		route: Route;
		claimOptions?: ClaimOptions;
		// Opens with one extra locomotive chosen, e.g. when the player pinned their locomotives.
		startWithExtra?: boolean;
		reduceMotion: boolean;
		onchoose: (payment: RoutePayment) => void;
		onclose: () => void;
		onpreview: (payment: RoutePayment | undefined) => void;
		// Claim choices of a mechanic, shown beside the cancel button on the side away from the payment pins.
		extras?: Snippet;
	} = $props();
	const routeId = $derived(route.id);
	const points = $derived(viewClaimScore(view, route, claimOptions));
	// Every legal payment, fewest locomotives first per color; the engine decides what is legal.
	const legal = $derived(viewRoutePayments(view, route.id, claimOptions, { includeExtraLocomotives: true }));
	const fewest = $derived(
		new Map(
			TRAIN_COLORS.flatMap(color => {
				const least = legal.find(payment => payment.paymentColor === color);
				return least ? [[color, least.locomotives] as const] : [];
			}),
		),
	);
	const mostExtra = $derived(
		Math.max(
			0,
			...legal.map(payment => payment.locomotives - (fewest.get(payment.paymentColor) ?? payment.locomotives)),
		),
	);
	let extra = $state(0);
	let initializedRouteId: string | undefined;
	$effect.pre(() => {
		if (routeId !== initializedRouteId) {
			initializedRouteId = routeId;
			extra = untrack(() => (startWithExtra && mostExtra > 0 ? 1 : 0));
		}
	});
	const chosenExtra = $derived(Math.min(extra, mostExtra));
	// The least-wild payment of each color, plus the locomotives the player chose to spend on top.
	const options = $derived.by(() => {
		const picked = legal.filter(
			payment => payment.locomotives === (fewest.get(payment.paymentColor) ?? 0) + chosenExtra,
		);
		// Paying only with locomotives is the same payment whatever the color, so it is offered once.
		const colored = picked.filter(payment => payment.cars > 0);
		return (colored.length ? colored : picked.slice(0, 1)).sort((a, b) => a.locomotives - b.locomotives);
	});
	let extrasWidth = $state(0),
		extrasHeight = $state(0);
	let container = $state<HTMLDivElement>();
	let x = $state(0),
		y = $state(0),
		placed = $state(false);
	let viewportWidth = $state(1600),
		viewportHeight = $state(1000);
	let active = $state<number>();
	const radius = 36;
	function pinPath(hx: number, hy: number, ox = 0, oy = 0) {
		const distance = Math.hypot(hx, hy);
		const ux = hx / distance,
			uy = hy / distance;
		const along = (radius * radius) / distance;
		const side = radius * Math.sqrt(1 - (radius / distance) ** 2);
		const ax = hx - ux * along - uy * side,
			ay = hy - uy * along + ux * side;
		const bx = hx - ux * along + uy * side,
			by = hy - uy * along - ux * side;
		return `M${ox} ${oy} L${ax + ox} ${ay + oy} A${radius} ${radius} 0 1 0 ${bx + ox} ${by + oy} Z`;
	}
	let closing = false;
	function position() {
		if (closing) return;
		const path = document.querySelector<SVGPathElement>(`#route-${routeId} .route-hitbox`);
		const matrix = path?.getScreenCTM();
		if (!path || !matrix || !container) return;
		const midpoint = path.getPointAtLength(path.getTotalLength() / 2);
		const anchor = new DOMPoint(midpoint.x, midpoint.y).matrixTransform(matrix);
		x = anchor.x;
		y = anchor.y;
		viewportWidth = innerWidth;
		viewportHeight = innerHeight;
		placed = true;
	}
	const heads = $derived.by(() => {
		if (!placed) return [];
		const spread = (Math.min(154, Math.max(44, (options.length - 1) * 32)) * Math.PI) / 180;
		const reach = Math.max(100, 82 / (2 * Math.sin(spread / (2 * Math.max(1, options.length - 1)))));
		const below = y < reach + radius + 18 && viewportHeight - y > y;
		const centers = options.map((_, i) => {
			const angle = (below ? Math.PI / 2 : -Math.PI / 2) + (i / Math.max(1, options.length - 1) - 0.5) * spread;
			return { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach };
		});
		const minX = Math.min(...centers.map(p => x + p.x - radius));
		const maxX = Math.max(...centers.map(p => x + p.x + radius));
		const minY = Math.min(...centers.map(p => y + p.y - radius));
		const maxY = Math.max(...centers.map(p => y + p.y + radius));
		const dx = minX < 16 ? 16 - minX : maxX > viewportWidth - 16 ? viewportWidth - 16 - maxX : 0;
		const dy = minY < 16 ? 16 - minY : maxY > viewportHeight - 16 ? viewportHeight - 16 - maxY : 0;
		return centers.map(p => {
			const hx = p.x + dx,
				hy = p.y + dy;
			const left = Math.min(0, hx - radius),
				top = Math.min(0, hy - radius);
			return {
				x: hx,
				y: hy,
				left,
				top,
				width: Math.max(0, hx + radius) - left,
				height: Math.max(0, hy + radius) - top,
				path: pinPath(hx, hy),
				hitPath: pinPath(hx, hy, -left, -top),
			};
		});
	});
	const closePosition = $derived.by(() => {
		const centroidY = heads.reduce((sum, head) => sum + head.y, 0) / Math.max(1, heads.length);
		const centerY =
			centroidY < 0
				? Math.max(46, ...heads.map(head => head.y + radius + 22))
				: Math.min(-46, ...heads.map(head => head.y - radius - 22));
		return { x: Math.max(16 - x, Math.min(0, viewportWidth - 16 - x)), y: centerY };
	});
	const extrasPosition = $derived.by(() => {
		const below = closePosition.y > 0;
		const top = below ? closePosition.y + 22 : closePosition.y - 22 - extrasHeight;
		return {
			x: Math.max(16 - x, Math.min(viewportWidth - 16 - x - extrasWidth, -extrasWidth / 2)),
			y: Math.max(16 - y, Math.min(viewportHeight - 16 - y - extrasHeight, top)),
		};
	});
	function preview(index?: number) {
		if (closing) return;
		active = index;
		onpreview(index === undefined ? undefined : options[index]);
	}
	function choose(payment: RoutePayment) {
		if (closing) return;
		closing = true;
		onchoose(payment);
	}
	function dismiss() {
		if (closing) return;
		closing = true;
		onclose();
	}
	$effect(() => {
		if (routeId && options.length) {
			let cancelled = false;
			preview();
			void tick().then(() => {
				if (!cancelled) position();
			});
			return () => {
				cancelled = true;
			};
		}
	});
	onMount(() => {
		let mounted = true;
		const trigger = document.activeElement;
		position();
		void tick().then(() => {
			if (mounted && !closing)
				container?.querySelector<HTMLButtonElement>('.payment-option')?.focus({ preventScroll: true });
		});

		const keyboard = (event: KeyboardEvent) => {
			if (closing) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				dismiss();
			}
			if (event.key === 'Tab') {
				const buttons = Array.from(container?.querySelectorAll<HTMLButtonElement>('button') ?? []);
				const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
				event.preventDefault();
				buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
			}
		};
		window.addEventListener('keydown', keyboard);
		window.addEventListener('resize', position);
		window.addEventListener('scroll', position, true);
		return () => {
			mounted = false;
			closing = true;
			onpreview(undefined);
			window.removeEventListener('keydown', keyboard);
			window.removeEventListener('resize', position);
			window.removeEventListener('scroll', position, true);
			void tick().then(() => {
				if (trigger instanceof HTMLElement || trigger instanceof SVGElement) {
					if (trigger.isConnected && trigger.getAttribute('aria-disabled') !== 'true')
						trigger.focus({ preventScroll: true });
				}
			});
		};
	});
</script>

<button
	class="payment-shield"
	type="button"
	tabindex="-1"
	aria-label="Dismiss route payment"
	onpointerdown={event => event.preventDefault()}
	onclick={event => {
		event.stopPropagation();
		dismiss();
	}}
></button>
<div
	class="route-payment"
	role="dialog"
	aria-modal="true"
	aria-label={`Choose route payment, ${points} point${points === 1 ? '' : 's'}`}
	bind:this={container}
	style:left={`${x}px`}
	style:top={`${y}px`}
	style:visibility={placed ? 'visible' : 'hidden'}
	transition:scale={{ start: 0.15, duration: reduceMotion ? 0 : 220 }}
	onoutrostart={() => (closing = true)}
>
	<svg class="pin-shapes" width="1" height="1" aria-hidden="true">
		{#each heads as head, i}
			<g class:active={active === i}>
				<path d={head.path} fill={routeColor(options[i]!.cars ? options[i]!.paymentColor : 'locomotive')} />
				<circle cx={head.x} cy={head.y} r="29" />
			</g>
		{/each}
	</svg>
	{#each heads as head, i}
		{@const payment = options[i]!}
		<button
			class="payment-option"
			style:left={`${head.left}px`}
			style:top={`${head.top}px`}
			style:width={`${head.width}px`}
			style:height={`${head.height}px`}
			style:clip-path={`path('${head.hitPath}')`}
			onpointerenter={() => preview(i)}
			onpointerleave={() => preview()}
			onfocus={() => preview(i)}
			onblur={() => preview()}
			onclick={() => choose(payment)}
			aria-label={`Claim with ${payment.cars ? `${payment.cars} ${payment.paymentColor} car${payment.cars === 1 ? '' : 's'}` : ''}${payment.cars && payment.locomotives ? ' and ' : ''}${payment.locomotives ? `${payment.locomotives} locomotive${payment.locomotives === 1 ? '' : 's'}` : ''}`}
		>
			<span
				class="pin-cost"
				style:left={`${head.x - radius - head.left}px`}
				style:top={`${head.y - radius - head.top}px`}
			>
				{#if payment.cars}<span class="cost"
						><strong>{payment.cars}</strong><TrainPieceIcon color={routeColor(payment.paymentColor)} /></span
					>{/if}
				{#if payment.locomotives}<span class="cost"
						><strong>{payment.locomotives}</strong><TrainPieceIcon color={routeColor('locomotive')} locomotive /></span
					>{/if}
			</span>
		</button>
	{/each}
	<div class="anchor" class:pointless={!points}>
		{#if points}<PointsSeal value={points} />{/if}
	</div>
	<button
		class="close"
		style:left={`${closePosition.x - 11}px`}
		style:top={`${closePosition.y - 11}px`}
		aria-label="Cancel route payment"
		onclick={dismiss}><XIcon size={14} /></button
	>
	{#if mostExtra > 0}
		<div
			class="wilds"
			role="group"
			aria-label="Extra locomotives"
			style:left={`${closePosition.x + 18}px`}
			style:top={`${closePosition.y - 13}px`}
		>
			<button
				type="button"
				disabled={chosenExtra === 0}
				aria-label="Spend one locomotive fewer"
				onclick={() => (extra = Math.max(0, chosenExtra - 1))}><MinusIcon size={11} weight="bold" /></button
			>
			<span class="wild-count" aria-live="polite"
				><TrainPieceIcon color={routeColor('locomotive')} locomotive width={18} height={16} /><strong
					>+{chosenExtra}</strong
				></span
			>
			<button
				type="button"
				disabled={chosenExtra >= mostExtra}
				aria-label="Spend one more locomotive"
				onclick={() => (extra = Math.min(mostExtra, chosenExtra + 1))}><PlusIcon size={11} weight="bold" /></button
			>
		</div>
	{/if}
	{#if extras}
		<div
			class="extras"
			style:left={`${extrasPosition.x}px`}
			style:top={`${extrasPosition.y}px`}
			bind:clientWidth={extrasWidth}
			bind:clientHeight={extrasHeight}
		>
			{@render extras()}
		</div>
	{/if}
</div>

<style>
	.extras {
		position: absolute;
		pointer-events: auto;
		width: max-content;
	}
	.payment-shield {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		z-index: 79;
		background: transparent;
	}
	.route-payment {
		position: fixed;
		z-index: 80;
		width: 0;
		height: 0;
		transform-origin: 0 0;
		color: #263d42;
		pointer-events: none;
	}
	.pin-shapes {
		position: absolute;
		inset: 0;
		overflow: visible;
		pointer-events: none;
		filter: drop-shadow(1px 3px 2px #33281855);
	}
	.pin-shapes path {
		stroke: #b09a6c;
		stroke-width: 1.8;
		stroke-linejoin: round;
	}
	.pin-shapes circle {
		fill: #fff3d9;
		stroke: #efdcaa;
		stroke-width: 1;
	}
	.pin-shapes g {
		transition: filter 130ms;
	}
	.pin-shapes .active {
		filter: brightness(1.12) drop-shadow(0 0 3px #fff0c2);
	}
	.payment-option {
		position: absolute;
		width: 72px;
		height: 72px;
		border: 0;
		padding: 0;
		background: none;
		color: inherit;
		pointer-events: auto;
		cursor: pointer;
	}
	.pin-cost {
		position: absolute;
		width: 72px;
		height: 72px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		transition: transform 130ms;
	}
	.payment-option:hover .pin-cost,
	.payment-option:focus-visible .pin-cost {
		transform: translateY(-2px);
	}
	.payment-option:focus-visible {
		outline: 2px solid #fff6d4;
		outline-offset: 3px;
	}
	.cost {
		display: flex;
		align-items: center;
		gap: 3px;
		height: 23px;
	}
	strong {
		font:
			700 19px/1 Georgia,
			serif;
	}
	.anchor {
		pointer-events: auto;
		clip-path: circle(50%);
		position: absolute;
		width: 50px;
		height: 50px;
		left: -25px;
		top: -25px;
		--seal-number-size: 26px;
	}
	/* Routes that score nothing (Japan's bullet trains) keep a plain knot where the pins meet. */
	.anchor.pointless {
		width: 18px;
		height: 18px;
		left: -9px;
		top: -9px;
		border-radius: 50%;
		background: #f7eed9;
		box-shadow: inset 0 0 0 3px #5c4a2d;
	}
	.wilds {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 3px;
		height: 26px;
		padding: 0 3px;
		border: 1px solid var(--border-paper-strong);
		border-radius: 13px;
		background: var(--surface-ticket);
		box-shadow: var(--shadow-paper);
		pointer-events: auto;
	}
	.wilds button {
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: var(--surface-card-stock);
		color: var(--ink-table);
		cursor: pointer;
	}
	.wilds button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.wild-count {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.wild-count strong {
		font-size: 13px;
	}
	.close {
		position: absolute;
		width: 22px;
		height: 22px;
		display: grid;
		place-items: center;
		border: 1px solid #b19a70;
		border-radius: 50%;
		background: #fff3d9;
		color: #384847;
		pointer-events: auto;
		cursor: pointer;
		box-shadow: 0 2px 4px #382d2733;
	}
	@media (prefers-reduced-motion: reduce) {
		.pin-shapes g,
		.pin-cost {
			transition: none;
		}
	}
</style>
