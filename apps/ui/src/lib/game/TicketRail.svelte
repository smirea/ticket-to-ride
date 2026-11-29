<script lang="ts">
	import {
		getGameMap,
		openingTicketMinimum,
		type ClientCommand,
		type DestinationTicket,
		type PlayerView,
		type PublicPlayerView,
		type TicketId,
	} from '@repo/game';
	import TicketIcon from 'phosphor-svelte/lib/TicketIcon';
	import { onMount, tick, untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { fly } from 'svelte/transition';
	import type { MechanicUi, PickCity } from '$lib/mechanics';
	import type { AnimationController } from './animation-controller.svelte';
	import DestinationCard from './DestinationCard.svelte';
	import { paperPose, type PaperPose } from './paper-pose';
	import RouteScoring from './RouteScoring.svelte';
	import TableStatus from './TableStatus.svelte';
	import TicketCountIcon from './TicketCountIcon.svelte';
	import TicketSelection from './TicketSelection.svelte';

	type Send = (cmd: ClientCommand) => void | boolean | Promise<void | boolean>;

	let {
		view,
		uis,
		controller,
		status,
		turnReady,
		busy,
		marketBusy,
		mustPass,
		hoveredCityId,
		celebratingId,
		pendingCompletionIds,
		reduceMotion,
		motionDuration,
		send,
		sendMechanic,
		pickCity,
		onbusy,
		previewTicketId = $bindable(),
		choosing = $bindable(false),
	}: {
		view: PlayerView;
		uis: readonly MechanicUi[];
		controller: AnimationController;
		status: {
			player: PublicPlayerView | undefined;
			active: boolean;
			yourTurn: boolean;
			message: string;
			detail?: string;
		};
		turnReady: boolean;
		busy: boolean;
		marketBusy: boolean;
		mustPass: boolean;
		hoveredCityId?: string;
		// The ticket presented by the completion celebration, which leaves its place on the rail meanwhile.
		celebratingId?: TicketId;
		// Completed tickets still waiting for their celebration; they are not stamped yet.
		pendingCompletionIds: readonly TicketId[];
		reduceMotion: boolean;
		motionDuration: number;
		send: Send;
		sendMechanic: Send;
		pickCity: PickCity;
		onbusy: (message: string | undefined) => void;
		previewTicketId?: TicketId;
		// True while the viewer chooses tickets, until the kept ones have flown onto the rail.
		choosing?: boolean;
	} = $props();

	const map = $derived(getGameMap(view.mapId));
	const self = $derived(view.self);
	const selection = $derived.by(() => {
		if (view.phase.type === 'opening-tickets' && self?.openingOffer) {
			return { ticketIds: self.openingOffer, minimum: openingTicketMinimum(view, self.openingOffer) };
		}
		if (view.phase.type === 'ticket-selection' && self?.ticketOffer) {
			return { ticketIds: self.ticketOffer, minimum: view.phase.minimum };
		}
		return undefined;
	});
	const offered = $derived(selection?.ticketIds.flatMap(id => map.ticket(id) ?? []) ?? []);

	let selectedIds = $state<TicketId[]>([]);
	let offerKey = '';
	let keptIds = $state<TicketId[]>([]);
	let closing = $state(false);
	let landed = $state(false);
	let frozenSheet = $state<{ top: number; left: number; width: number }>();
	let collection = $state<HTMLDivElement>();
	let areaHeight = $state(480);
	let completedOrder = $state<TicketId[]>(untrack(() => [...(view.self?.completedTickets ?? [])]));
	let reordering = $state(false);
	let cityReordering = $state(false);
	let cityScrollTop: number | undefined;
	let cityVersion = 0;

	const held = $derived([...new Set([...(self?.tickets ?? []), ...keptIds])].flatMap(id => map.ticket(id) ?? []));
	const completedIds = $derived(new Set(self?.completedTickets ?? []));
	const ordered = $derived(
		[...held].sort((a, b) => {
			const ai = completedOrder.indexOf(a.id),
				bi = completedOrder.indexOf(b.id);
			return (ai < 0 ? Infinity : ai) - (bi < 0 ? Infinity : bi);
		}),
	);
	const cityTickets = $derived(
		hoveredCityId ? ordered.filter(ticket => ticket.cityA === hoveredCityId || ticket.cityB === hoveredCityId) : [],
	);
	const cityTicketIds = $derived(new Set(cityTickets.map(ticket => ticket.id)));
	const visible = $derived(
		cityTickets.length ? [...cityTickets, ...ordered.filter(ticket => !cityTicketIds.has(ticket.id))] : ordered,
	);
	const step = $derived(
		Math.max(
			selection && !closing ? 26 : 30,
			Math.min(92, (areaHeight - 100) / Math.max(1, (cityTickets.length || visible.length) - 1)),
		),
	);
	const restHeight = $derived(visible.length ? `${114 + Math.max(0, visible.length - 1) * 92}px` : '0px');

	$effect(() => {
		choosing = Boolean(selection) && !closing;
	});

	// Tickets completed without a celebration (a reload, a reconnect, reduced motion) are stamped at once.
	$effect(() => {
		const done = [...completedIds];
		const waiting = new Set([...pendingCompletionIds, ...(celebratingId ? [celebratingId] : [])]);
		const missing = done.filter(id => !completedOrder.includes(id) && !waiting.has(id));
		if (missing.length) completedOrder = [...completedOrder, ...missing];
	});

	$effect(() => {
		const key = selection?.ticketIds.join('|') ?? '';
		if (key !== offerKey) {
			offerKey = key;
			selectedIds = [];
			previewTicketId = undefined;
		}
	});

	// Hovering a city on the board pulls its tickets to the top of the rail.
	$effect(() => {
		const city = hoveredCityId;
		void cityPreview(city);
	});
	async function cityPreview(city: string | undefined) {
		const version = ++cityVersion;
		cityReordering = true;
		if (city && cityScrollTop === undefined) cityScrollTop = collection?.scrollTop ?? 0;
		await tick();
		if (version !== cityVersion) return;
		collection?.scrollTo({ top: city ? 0 : (cityScrollTop ?? 0), behavior: 'instant' });
		if (!city) cityScrollTop = undefined;
		await new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : motionDuration + 30));
		if (version === cityVersion) cityReordering = false;
	}

	onMount(() => {
		const measure = new ResizeObserver(([entry]) => {
			if (entry) areaHeight = entry.contentRect.height;
		});
		if (collection) measure.observe(collection);
		return () => measure.disconnect();
	});

	/** Where a held ticket lies on the rail, for a flight to start from. */
	export function ticketPose(id: TicketId): PaperPose | undefined {
		const element = document.querySelector<HTMLElement>(`[data-held-ticket="${id}"] .destination-card`);
		return element ? paperPose(element) : undefined;
	}

	/** Moves a just-completed ticket to the top of the rail and resolves with where it now lies. */
	export async function insertCompleted(id: TicketId): Promise<PaperPose | undefined> {
		reordering = true;
		completedOrder = [id, ...completedOrder.filter(other => other !== id)];
		await tick();
		collection?.scrollTo({ top: 0, behavior: 'instant' });
		await new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : motionDuration + 30));
		const target = document.querySelector<HTMLElement>(`[data-held-ticket="${id}"] .destination-card`);
		if (!target) return undefined;
		await Promise.allSettled((target.parentElement?.getAnimations() ?? []).map(animation => animation.finished));
		return paperPose(target);
	}

	export function markCompleted(id: TicketId): void {
		reordering = false;
		if (!completedOrder.includes(id)) completedOrder = [id, ...completedOrder];
	}

	function toggle(id: TicketId) {
		previewTicketId = id;
		selectedIds = selectedIds.includes(id) ? selectedIds.filter(ticket => ticket !== id) : [...selectedIds, id];
	}

	const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, reduceMotion ? 0 : ms));

	// The kept tickets fly from the offer onto the rail before the choice is sent.
	async function keep() {
		if (!selection || selectedIds.length < selection.minimum || busy) return;
		const opening = view.phase.type === 'opening-tickets';
		const ids = [...selectedIds];
		onbusy('Keeping tickets');
		const sheet = document.querySelector<HTMLElement>('.ticket-selection-sheet');
		if (sheet) frozenSheet = { top: sheet.offsetTop, left: sheet.offsetLeft, width: sheet.offsetWidth };
		const sources = ids.map(id => {
			const element = document.querySelector<HTMLElement>(`[data-offer-ticket="${id}"]`);
			return { id, element, from: element ? paperPose(element) : undefined };
		});
		const offerElements = () =>
			ids.flatMap(id => document.querySelector<HTMLElement>(`[data-offer-ticket="${id}"]`) ?? []);
		closing = true;
		previewTicketId = undefined;
		keptIds = ids;
		landed = false;
		try {
			await tick();
			await pause(360);
			if (collection) areaHeight = collection.clientHeight;
			await tick();
			const flights = await Promise.all(
				sources.map(async ({ id, element, from }, index) => {
					const target = document.querySelector<HTMLElement>(`[data-held-ticket="${id}"]`);
					const ticket = map.ticket(id);
					if (!element || !from || !target || !ticket) return undefined;
					const flight = controller.launch({ ticket, from, to: paperPose(target), delay: index * 120 });
					element.style.visibility = 'hidden';
					await flight.landed;
					return flight.id;
				}),
			);
			landed = true;
			for (const element of offerElements()) element.style.visibility = 'hidden';
			await tick();
			controller.drop(...flights.filter((id): id is number => id !== undefined));
			await pause(100);
			const accepted = await send(
				opening ? { type: 'keep-opening-tickets', ticketIds: ids } : { type: 'keep-tickets', ticketIds: ids },
			);
			if (accepted === false) {
				for (const element of offerElements()) {
					element.style.visibility = '';
					element.getAnimations().forEach(animation => animation.cancel());
				}
				return;
			}
			await tick();
			await pause(320);
		} finally {
			closing = false;
			frozenSheet = undefined;
			keptIds = [];
			landed = false;
			previewTicketId = undefined;
			onbusy(undefined);
		}
	}

	function ticketLabel(ticket: DestinationTicket) {
		const name = (id: string) => map.city(id)?.name ?? id;
		return `${name(ticket.cityA)} to ${name(ticket.cityB)}, ${ticket.points} points${completedOrder.includes(ticket.id) ? ', completed' : ''}`;
	}
</script>

<TableStatus {...status} />
<div
	class="ticket-summary"
	role="group"
	aria-label={`${completedIds.size} completed tickets, ${held.length - completedIds.size} unfinished tickets`}
>
	{#if completedIds.size > 0}<span><strong>{completedIds.size}</strong><TicketCountIcon complete /></span>{/if}
	{#if held.length > completedIds.size}<span><strong>{held.length - completedIds.size}</strong><TicketCountIcon /></span
		>{/if}
</div>
<div
	class="ticket-collection"
	class:reordering={reordering || cityReordering || Boolean(hoveredCityId)}
	class:empty={visible.length === 0}
	style:height={restHeight}
	style:--ticket-step={`${step}px`}
	style:--held-height={restHeight}
	bind:this={collection}
	role="region"
	aria-label="Your destination tickets"
>
	{#each visible as ticket, index (ticket.id)}
		<button
			class="ticket-button"
			animate:flip={{ duration: motionDuration }}
			data-held-ticket={ticket.id}
			style:visibility={(keptIds.includes(ticket.id) && !landed) || celebratingId === ticket.id ? 'hidden' : undefined}
			style:--ticket-angle={`${[-2.4, 1.5, -1.2, 2][index % 4]}deg`}
			style:--ticket-layer={index + 1}
			class:previewed={previewTicketId === ticket.id || cityTicketIds.has(ticket.id)}
			class:city-muted={Boolean(hoveredCityId) && !cityTicketIds.has(ticket.id)}
			in:fly={{
				x: 100,
				y: -8,
				duration: reduceMotion || keptIds.includes(ticket.id) ? 0 : 420,
				delay: reduceMotion || keptIds.includes(ticket.id) ? 0 : index * 25,
			}}
			aria-label={ticketLabel(ticket)}
			aria-pressed={previewTicketId === ticket.id}
			onmouseenter={() => (previewTicketId = ticket.id)}
			onmouseleave={() => (previewTicketId = undefined)}
			onblur={() => (previewTicketId = undefined)}
			onfocus={() => (previewTicketId = ticket.id)}
			onclick={() => (previewTicketId = ticket.id)}
		>
			<DestinationCard
				{ticket}
				selected={previewTicketId === ticket.id || cityTicketIds.has(ticket.id)}
				complete={completedOrder.includes(ticket.id)}
				animateCompletion={false}
			>
				{#each uis as ui, uiIndex (uiIndex)}
					{#if ui.TicketStamp}{@const Stamp = ui.TicketStamp}<Stamp {view} {ticket} />{/if}
				{/each}
			</DestinationCard>
		</button>
	{:else}<p class="empty-tickets">{held.length ? 'All connected' : 'No tickets yet'}</p>{/each}
</div>
{#if selection}
	<div
		class="ticket-selection-sheet"
		style:position={frozenSheet ? 'absolute' : undefined}
		style:top={frozenSheet ? `${frozenSheet.top}px` : undefined}
		style:left={frozenSheet ? `${frozenSheet.left}px` : undefined}
		style:width={frozenSheet ? `${frozenSheet.width}px` : undefined}
		style:margin={frozenSheet ? '0' : undefined}
		out:fly={{ x: -110, duration: motionDuration }}
		in:fly={{ x: -160, duration: reduceMotion ? 0 : 480 }}
	>
		<TicketSelection
			tickets={offered}
			{selectedIds}
			minimum={selection.minimum}
			disabled={busy || closing}
			{reduceMotion}
			ontoggle={toggle}
			onpreview={id => (previewTicketId = id)}
			onkeep={keep}
		/>
	</div>
{:else if mustPass}
	<button
		class="draw-tickets"
		disabled={busy}
		onclick={() => {
			onbusy('Passing');
			void Promise.resolve(send({ type: 'pass' })).finally(() => onbusy(undefined));
		}}><span>Pass turn</span></button
	>
{:else}
	<button
		class="draw-tickets"
		disabled={!turnReady || !view.legal.canDrawTickets}
		onclick={() => {
			onbusy('Drawing tickets');
			void Promise.resolve(send({ type: 'draw-destination-tickets' })).finally(() => onbusy(undefined));
		}}
		aria-label={`Draw destination tickets. ${view.destinationDeckCount} remain.`}
		><TicketIcon size={25} /><span>Draw tickets</span></button
	>
{/if}
<div class="mechanic-actions">
	{#each uis as ui, uiIndex (uiIndex)}
		{#if ui.TurnActions}
			{@const Actions = ui.TurnActions}
			<Actions {view} send={sendMechanic} {pickCity} disabled={!turnReady} />
		{/if}
		{#if ui.SidebarPanel}
			{@const Panel = ui.SidebarPanel}
			<Panel {view} />
		{/if}
		{#if ui.DrawPile}
			{@const Pile = ui.DrawPile}
			<Pile {view} send={sendMechanic} disabled={busy || marketBusy || view.currentPlayerId !== view.viewerId} />
		{/if}
	{/each}
</div>
<div class="route-scoring-reference"><RouteScoring /></div>

<style>
	.mechanic-actions {
		display: contents;
	}
	.route-scoring-reference {
		width: 196px;
		max-width: calc(100% - 40px);
		margin: auto 0 0 16px;
		padding-top: 20px;
		flex-shrink: 0;
	}
	.ticket-summary {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 18px;
		margin: 12px 18px 0;
		color: var(--ink-sepia);
		font: 700 16px/1 var(--font-serif);
	}
	.ticket-summary strong {
		font-variant-numeric: lining-nums tabular-nums;
		transform: translateY(-0.04em);
	}
	.ticket-summary > span {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.ticket-collection {
		overflow-anchor: none;
		position: relative;
		min-height: 0;
		flex: 0 1 auto;
		display: flex;
		flex-direction: column;
		padding: 15px 18px 18px;
		overflow: auto;
		scrollbar-width: thin;
		scrollbar-color: #a5997b55 transparent;
		pointer-events: none;
	}
	.ticket-collection.empty {
		display: none;
	}
	:global(.choosing-tickets) .ticket-collection {
		max-height: 220px;
		min-height: min(198px, var(--held-height));
	}
	.ticket-button {
		pointer-events: auto;
		position: relative;
		flex-shrink: 0;
		width: 100%;
		height: 82px;
		padding: 0;
		border: 0;
		border-radius: 3px;
		background: none;
		transform: rotate(var(--ticket-angle));
		transform-origin: 20% 50%;
		z-index: var(--ticket-layer);
		transition:
			transform 220ms var(--ease-paper),
			filter 220ms,
			opacity 180ms;
	}
	.ticket-collection.reordering .ticket-button {
		transition: opacity 180ms;
	}
	.ticket-button.city-muted {
		opacity: 0.28;
	}
	.ticket-button + .ticket-button {
		margin-top: calc(var(--ticket-step) - 82px);
	}
	.ticket-button :global(.destination-card) {
		pointer-events: none;
		min-height: 0;
		transition: transform 220ms var(--ease-paper);
	}
	.ticket-button.previewed :global(.destination-card) {
		transform: translate(5px, -5px);
	}
	.ticket-button.previewed {
		z-index: var(--z-inspector);
		filter: drop-shadow(0 7px 5px #3d302733);
	}
	.empty-tickets {
		margin: 0;
		color: var(--ink-faint);
		font-size: 12px;
		line-height: 1.5;
	}
	.draw-tickets {
		flex-shrink: 0;
		align-self: start;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		margin: 12px 0 0 25px;
		padding: 11px 21px;
		border: 1px solid var(--border-ticket);
		border-radius: 3px;
		background: var(--surface-ticket);
		box-shadow: var(--shadow-ticket);
		transform: rotate(-2deg);
		transition: transform 170ms ease;
	}
	.draw-tickets:hover:not(:disabled) {
		transform: rotate(0) translateY(-3px);
	}
	.draw-tickets > span {
		font-size: 12px;
		font-weight: 600;
	}
	.draw-tickets:disabled {
		opacity: 0.5;
	}
	.ticket-selection-sheet {
		position: relative;
		z-index: var(--z-ticket-sheet);
		flex-shrink: 0;
		margin: 8px 4px 0 12px;
		transform: rotate(-1deg);
	}
	@media (max-width: 1100px) and (orientation: portrait) {
		:global(.game-shell:not(.portrait-board)) .ticket-selection-sheet :global(.offers) {
			display: grid;
			grid-template-columns: repeat(auto-fill, minmax(236px, 1fr));
		}
		/* Under a full-width board the sidebar is short, so the scoring card moves beside the market. */
		:global(.game-shell:not(.portrait-board)) .route-scoring-reference {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ticket-button,
		.ticket-button :global(.destination-card),
		.draw-tickets {
			transition: none;
		}
	}
</style>
