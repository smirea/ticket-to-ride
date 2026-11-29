<script lang="ts">
	import {
		commandFor,
		getGameMap,
		openingTicketMinimum,
		viewReject,
		viewRoutePayments,
		viewRouteScore,
		viewShortestTicketConnection,
		type AnimationCue,
		type ClaimOptions,
		type ClientCommand,
		type DestinationTicket,
		type PlayerView,
		type Route,
		type RouteId,
		type RoutePayment as Payment,
		type TicketId,
		type TrainCard as Card,
	} from '@repo/game';
	import TrophyIcon from 'phosphor-svelte/lib/TrophyIcon';
	import GearSixIcon from 'phosphor-svelte/lib/GearSixIcon';
	import BookOpenIcon from 'phosphor-svelte/lib/BookOpenIcon';
	import XIcon from 'phosphor-svelte/lib/XIcon';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { playerColor } from '$lib/design/tokens';
	import { boardArt } from '$lib/maps';
	import { mechanicUis, type PickCity } from '$lib/mechanics';
	import { preserveDebugId, readJson, writeJson } from '$lib/session/storage';
	import { AnimationController } from './animation-controller.svelte';
	import Brand from './Brand.svelte';
	import CardFlight from './CardFlight.svelte';
	import ClaimFlight from './ClaimFlight.svelte';
	import FinalStandings from './FinalStandings.svelte';
	import GameBoard from './GameBoard.svelte';
	import GameText from './GameText.svelte';
	import HandFan from './HandFan.svelte';
	import MarketTray from './MarketTray.svelte';
	import PlayerPlaque from './PlayerPlaque.svelte';
	import RoutePayment from './RoutePayment.svelte';
	import RouteScoring from './RouteScoring.svelte';
	import TicketCelebration from './TicketCelebration.svelte';
	import TicketRail from './TicketRail.svelte';
	import TravelJournal from './TravelJournal.svelte';
	import { setGameMapContext } from './map-context';
	import type { PaperPose } from './paper-pose';
	import type { RouteHint } from './RouteHintToken.svelte';

	type Send = (cmd: ClientCommand) => void | boolean | Promise<void | boolean>;
	type Props = {
		view: PlayerView;
		// The cues of the change that produced `view`; a new `cueVersion` marks a new batch.
		cues?: readonly AnimationCue[];
		cueVersion?: number;
		send: Send;
		onrestart?: () => void;
		ongamespeedchange?: (speed: number) => void;
		onidlechange?: (idle: boolean) => void;
		debug?: boolean;
	};
	let {
		view,
		cues = [],
		cueVersion = 0,
		send,
		onrestart,
		ongamespeedchange,
		onidlechange,
		debug = false,
	}: Props = $props();

	const PREFERENCES_KEY = 'ticket-to-travel:preferences:v1';
	const map = $derived(getGameMap(view.mapId));
	// Tall boards take the full table height; the hand and market stack beside or below them.
	const portraitBoard = $derived(boardArt(map.id).aspect < 1);
	const uis = $derived(mechanicUis(map));
	const viewerId = $derived(view.viewerId);
	const self = $derived(view.self);
	setGameMapContext(() => view.mapId);

	let reduceMotion = $state(false);
	let board = $state<ReturnType<typeof GameBoard>>();
	let rail = $state<ReturnType<typeof TicketRail>>();
	const controller = new AnimationController({
		reduceMotion: () => reduceMotion,
		claimSprites: async (route, color) => (await board?.claimSprites(route, color)) ?? [],
	});
	untrack(() => controller.reset(view));
	let consumedVersion = untrack(() => cueVersion);
	// Before the new view renders, so cards and carriages still in flight are held back from it.
	$effect.pre(() => {
		const version = cueVersion;
		const current = view;
		untrack(() => {
			if (version === consumedVersion) {
				controller.follow(current);
				return;
			}
			consumedVersion = version;
			controller.consume(cues, current);
		});
	});
	onDestroy(() => controller.destroy());

	let busy = $state(false);
	let actionInFlight = $state<string>();
	let claimOptions = $state<ClaimOptions>({});
	let cityPick = $state<{ cityIds: readonly string[]; prompt: string; resolve: (cityId?: string) => void }>();
	let selectedRouteId = $state<RouteId>();
	let paymentRoute = $state<Route>();
	let previewPayment = $state<Payment>();
	let previewTicketId = $state<TicketId>();
	let hoveredCityId = $state<string>();
	let hoveredRoute = $state<Route>();
	let hoveredCard = $state<Card>();
	let pinnedCard = $state<Card>();
	let settingsOpen = $state(false);
	let historyOpen = $state(false);
	let journalPreview = $state<{ routeId?: string; ticket?: DestinationTicket }>();
	let gameSpeed = $state(1);
	let preferencesLoaded = $state(false);
	let dialog = $state<HTMLDialogElement>();
	let dialogTrigger: HTMLElement | null = null;
	let resultsDismissed = $state(false);
	let choosingTickets = $state(false);
	let completionTicket = $state<{ ticket: DestinationTicket; from: PaperPose }>();
	let playTray = $state<HTMLElement>();
	let trainCardWidth = $state(92);

	const animating = $derived(controller.playing);
	const over = $derived(view.phase.type === 'game-over');
	const mechanicPhase = $derived(view.phase.type === 'mechanic');
	const viewer = $derived(view.players.find(player => player.id === viewerId));
	const currentPlayer = $derived(view.players.find(player => player.id === view.currentPlayerId));
	const isViewerTurn = $derived(view.phase.type === 'turn' && view.currentPlayerId === viewerId);
	const mustPass = $derived(view.legal.mustPass);
	const turnReady = $derived(
		!busy &&
			!animating &&
			!completionTicket &&
			isViewerTurn &&
			view.phase.type === 'turn' &&
			view.phase.drawsTaken === 0,
	);
	const displayHand = $derived(controller.displayHand(self?.hand));
	const activeCard = $derived(paymentRoute || hoveredCityId ? undefined : (hoveredCard ?? pinnedCard));
	const openingChoosers = $derived(
		view.phase.type === 'opening-tickets'
			? view.players.filter(player => view.openingPendingPlayerIds.includes(player.id))
			: [],
	);
	const activePlayer = $derived.by(() => {
		const phase = view.phase;
		if (phase.type === 'opening-tickets') return openingChoosers.length === 1 ? openingChoosers[0] : undefined;
		if (phase.type === 'ticket-selection') return view.players.find(player => player.id === phase.playerId);
		return currentPlayer;
	});
	const selectionMinimum = $derived.by(() => {
		if (view.phase.type === 'opening-tickets' && self?.openingOffer) {
			return openingTicketMinimum(view, self.openingOffer);
		}
		return view.phase.type === 'ticket-selection' && self?.ticketOffer ? view.phase.minimum : undefined;
	});
	const heldTickets = $derived((self?.tickets ?? []).flatMap(id => map.ticket(id) ?? []));
	const cityTickets = $derived(
		hoveredCityId ? heldTickets.filter(ticket => ticket.cityA === hoveredCityId || ticket.cityB === hoveredCityId) : [],
	);
	const ticketCityCounts = $derived(
		Object.fromEntries(
			map.cities.map(city => [
				city.id,
				heldTickets.filter(ticket => ticket.cityA === city.id || ticket.cityB === city.id).length,
			]),
		),
	);
	const highlightedTicket = $derived(
		completionTicket?.ticket ?? journalPreview?.ticket ?? (previewTicketId ? map.ticket(previewTicketId) : undefined),
	);
	const highlightedTickets = $derived(
		completionTicket
			? [completionTicket.ticket]
			: cityTickets.length
				? cityTickets
				: highlightedTicket
					? [highlightedTicket]
					: [],
	);
	const paymentsByRoute = $derived(new Map(map.routes.map(route => [route.id, viewRoutePayments(view, route.id)])));
	const showResults = $derived(
		over && !resultsDismissed && !busy && !completionTicket && !controller.completions.length,
	);
	const panel = $derived(settingsOpen ? 'settings' : showResults ? 'results' : null);
	let visiblePanel = $state<'settings' | 'results' | null>(null);
	let panelClosing = $state(false);
	const motionDuration = $derived(reduceMotion ? 0 : 260);
	const idle = $derived(!busy && !animating && !settingsOpen && !completionTicket);
	$effect(() => onidlechange?.(idle));

	const pickCity: PickCity = (cityIds, prompt) => {
		cityPick?.resolve();
		return new Promise(resolve => {
			cityPick = {
				cityIds,
				prompt,
				resolve: cityId => {
					cityPick = undefined;
					resolve(cityId);
				},
			};
		});
	};
	$effect(() => {
		if (cityPick && !turnReady && !mechanicPhase) untrack(() => cityPick?.resolve());
	});

	function setBusy(message: string | undefined) {
		busy = Boolean(message);
		actionInFlight = message;
	}

	async function sendMechanic(cmd: ClientCommand) {
		busy = true;
		try {
			return await send(cmd);
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		const saved = readJson(PREFERENCES_KEY);
		const speed = typeof saved === 'object' && saved !== null && 'gameSpeed' in saved ? saved.gameSpeed : undefined;
		if (speed === 0 || speed === 1 || speed === 2) gameSpeed = speed;
		preferencesLoaded = true;
		ongamespeedchange?.(gameSpeed);
		const preference = matchMedia('(prefers-reduced-motion: reduce)');
		reduceMotion = preference.matches;
		const update = () => (reduceMotion = preference.matches);
		preference.addEventListener('change', update);
		const measureCards = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const stacked = portraitBoard || matchMedia('(max-width: 1100px) and (orientation: portrait)').matches;
			trainCardWidth = Math.max(
				42,
				Math.min(120, Math.floor((entry.contentRect.width - (stacked ? 78 : 160)) / (stacked ? 6 : 10.6))),
			);
		});
		if (playTray) measureCards.observe(playTray);
		return () => {
			preference.removeEventListener('change', update);
			measureCards.disconnect();
		};
	});

	$effect(() => {
		if (!preferencesLoaded) return;
		writeJson(PREFERENCES_KEY, { gameSpeed });
	});

	// A completed ticket is celebrated once the table is quiet: lifted from the rail, traced on the board, stamped.
	$effect(() => {
		if (
			!busy &&
			!animating &&
			!paymentRoute &&
			!choosingTickets &&
			!completionTicket &&
			!settingsOpen &&
			!historyOpen &&
			controller.completions.length
		)
			untrack(beginTicketCompletion);
	});
	function beginTicketCompletion() {
		const id = controller.takeCompletion();
		if (!id) return;
		const ticket = map.ticket(id);
		const from = rail?.ticketPose(id);
		if (!ticket || reduceMotion || !from || !self?.completedTickets.includes(id)) {
			rail?.markCompleted(id);
			return;
		}
		previewTicketId = undefined;
		hoveredCard = undefined;
		hoveredRoute = undefined;
		completionTicket = { ticket, from };
	}
	function finishTicketCompletion() {
		if (completionTicket) rail?.markCompleted(completionTicket.ticket.id);
		completionTicket = undefined;
	}

	function previewCity(cityId?: string) {
		if (cityId && (busy || paymentRoute || !ticketCityCounts[cityId])) return;
		hoveredCityId = cityId;
		if (cityId) {
			previewTicketId = undefined;
			hoveredRoute = undefined;
		}
	}
	$effect(() => {
		if ((busy || paymentRoute) && hoveredCityId) untrack(() => previewCity());
	});
	$effect(() => {
		if (!turnReady) paymentRoute = undefined;
		if (selectedRouteId && !busy && (!turnReady || view.claimedRoutes[selectedRouteId])) selectedRouteId = undefined;
	});
	$effect(() => {
		if (!over) resultsDismissed = false;
	});
	$effect(() => {
		if (!dialog) return;
		const element = dialog;
		let motion: Animation | undefined;
		if (panel) {
			visiblePanel = panel;
			panelClosing = false;
			if (!element.open) {
				dialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
				element.showModal();
				motion = element.animate(
					[
						{ opacity: 0, transform: 'translateX(50px) rotate(1deg)' },
						{ opacity: 1, transform: 'translateX(0) rotate(-.4deg)' },
					],
					{ duration: motionDuration, easing: 'cubic-bezier(.2,.8,.2,1)' },
				);
			}
		} else if (element.open) {
			panelClosing = true;
			motion = element.animate(
				[
					{ opacity: 1, transform: 'translateX(0) rotate(-.4deg)' },
					{ opacity: 0, transform: 'translateX(35px) rotate(.5deg)' },
				],
				{ duration: reduceMotion ? 0 : 180, easing: 'ease-in', fill: 'forwards' },
			);
			void motion.finished
				.then(() => {
					element.close();
					visiblePanel = null;
					panelClosing = false;
					dialogTrigger?.focus();
				})
				.catch(() => {});
		}
		return () => motion?.cancel();
	});

	// The payments the chooser offers by default: the least-wild one per color, all-locomotive payments once.
	function defaultPayments(route: Route): Payment[] {
		const options = paymentsByRoute.get(route.id) ?? [];
		const colored = options.filter(option => option.cars > 0);
		return (colored.length ? colored : options.slice(0, 1)).sort((a, b) => a.locomotives - b.locomotives);
	}
	function claimInfo(route: Route, card?: Card) {
		const choice = defaultPayments(route).find(
			option =>
				!card || (card === 'locomotive' ? option.locomotives > 0 : option.paymentColor === card && option.cars > 0),
		);
		return {
			color: choice?.paymentColor ?? (route.color === 'gray' ? undefined : route.color),
			locomotives: choice?.locomotives ?? 0,
			cars: choice?.cars ?? 0,
			ok: Boolean(choice),
			points: viewRouteScore(view, route),
		};
	}
	const eligibleRouteIds = $derived(
		activeCard ? map.routes.filter(route => claimInfo(route, activeCard).ok).map(route => route.id) : undefined,
	);
	const routeHints = $derived(
		activeCard
			? Object.fromEntries(
					map.routes.flatMap(route => {
						const info = claimInfo(route, activeCard);
						return info.ok && info.color
							? [[route.id, { points: info.points, cars: info.cars, color: info.color, wilds: info.locomotives }]]
							: [];
					}),
				)
			: {},
	);
	const hoverInfo = $derived(hoveredRoute ? claimInfo(hoveredRoute, pinnedCard) : undefined);
	const routeHover = $derived.by(() => {
		const route = hoveredRoute;
		if (!route || paymentRoute || busy || historyOpen || hoveredCityId) return undefined;
		const points = viewRouteScore(view, route);
		const options = defaultPayments(route);
		const hints: RouteHint[] = options.length
			? options.map(option => ({ points, cars: option.cars, color: option.paymentColor, wilds: option.locomotives }))
			: [{ points, unavailable: true }];
		return { routeId: route.id, hints };
	});

	function cardRelevant(card: Card) {
		if (previewPayment)
			return (
				(card === previewPayment.paymentColor && previewPayment.cars > 0) ||
				(card === 'locomotive' && previewPayment.locomotives > 0)
			);
		if (!hoveredRoute || !hoverInfo) return !activeCard || activeCard === card;
		return card === hoverInfo.color || (card === 'locomotive' && hoverInfo.locomotives > 0);
	}
	function cardEmphasis(card: Card): 'raised' | 'dimmed' | undefined {
		if (busy) return undefined;
		const raised = previewPayment
			? cardRelevant(card)
			: (Boolean(hoveredRoute) && cardRelevant(card)) || pinnedCard === card;
		if (raised) return 'raised';
		return (previewPayment || hoveredRoute || activeCard) && !cardRelevant(card) ? 'dimmed' : undefined;
	}

	function canDrawFaceUp(_card: Card, index: number) {
		return !busy && !animating && isViewerTurn && view.legal.canDrawFaceUpIndices.includes(index);
	}
	async function drawCard(index?: number) {
		if (busy || animating || !isViewerTurn) return;
		setBusy('Drawing a card');
		try {
			await send(index === undefined ? { type: 'draw-train-deck' } : { type: 'draw-face-up', index });
		} finally {
			setBusy(undefined);
		}
	}

	function describeTurn() {
		if (completionTicket) return 'Connected';
		if (over) return 'Journey complete';
		if (actionInFlight) return actionInFlight;
		if (controller.claimFlight) return 'Placing trains';
		if (choosingTickets) return 'Choose your tickets';
		const phase = view.phase;
		if (phase.type === 'opening-tickets') {
			const names = openingChoosers.map(player => player.name);
			return `Waiting for ${names.length > 2 ? `${names.length} players` : names.join(' and ')}`;
		}
		if (phase.type === 'ticket-selection') {
			const choosing = view.players.find(player => player.id === phase.playerId);
			return `${choosing?.name ?? 'A player'} is choosing tickets`;
		}
		if (cityPick) return cityPick.prompt;
		if (mechanicPhase) {
			const text = uis.map(ui => ui.describePhase?.(view)).find(Boolean);
			return text ?? (isViewerTurn ? 'Finish your move' : `${currentPlayer?.name ?? 'A player'} is playing`);
		}
		if (!isViewerTurn) return `${currentPlayer?.name ?? 'A player'} is playing`;
		if (mustPass) return 'No move left';
		return phase.type === 'turn' && phase.drawsTaken === 1 ? 'Draw one more card' : 'Your move';
	}
	const status = $derived({
		player: busy && actionInFlight ? viewer : over ? undefined : activePlayer,
		active: busy || (!over && (isViewerTurn || choosingTickets)),
		yourTurn: isViewerTurn,
		message: describeTurn(),
		detail:
			choosingTickets && selectionMinimum !== undefined
				? `Keep at least ${selectionMinimum}`
				: view.finalRound && !over
					? `${view.finalRound.turnsRemaining} ${view.finalRound.turnsRemaining === 1 ? 'turn' : 'turns'} remaining`
					: undefined,
	});

	function selectRoute(route: Route, pointerType?: string) {
		if (!turnReady || paymentRoute) return;
		previewTicketId = undefined;
		const options = defaultPayments(route);
		if (!options.length) return;
		claimOptions = {};
		const extraLocomotives =
			pinnedCard === 'locomotive' &&
			viewRoutePayments(view, route.id, undefined, { includeExtraLocomotives: true }).length >
				(paymentsByRoute.get(route.id)?.length ?? 0);
		// A tap can land on the wrong route, so touch and pen always confirm in the chooser.
		if (
			options.length > 1 ||
			extraLocomotives ||
			pointerType === 'touch' ||
			pointerType === 'pen' ||
			uis.some(ui => ui.needsClaimChoice?.(view, route))
		) {
			paymentRoute = route;
			hoveredRoute = undefined;
			hoveredCard = undefined;
			historyOpen = false;
			journalPreview = undefined;
			selectedRouteId = route.id;
			return;
		}
		void claimRoute(route, options[0]!);
	}
	async function claimRoute(route: Route, payment: Payment) {
		const options = $state.snapshot(claimOptions) as ClaimOptions;
		const cmd: ClientCommand = {
			type: 'claim-route',
			routeId: route.id,
			paymentColor: payment.paymentColor,
			locomotives: payment.locomotives,
			...(Object.keys(options).length ? { options } : {}),
		};
		if (!turnReady || !viewerId || viewReject(view, commandFor(viewerId, cmd)) !== null) return;
		setBusy('Placing trains');
		paymentRoute = undefined;
		selectedRouteId = route.id;
		try {
			if ((await send(cmd)) !== false) {
				pinnedCard = undefined;
				hoveredCard = undefined;
				hoveredRoute = undefined;
			}
		} finally {
			setBusy(undefined);
			selectedRouteId = undefined;
		}
	}

	function closePanel() {
		if (choosingTickets && !settingsOpen) return;
		settingsOpen = false;
		selectedRouteId = undefined;
		if (showResults) resultsDismissed = true;
	}
	function cancelDialog(event: Event) {
		event.preventDefault();
		closePanel();
	}
	function restart() {
		closePanel();
		resultsDismissed = false;
		onrestart?.();
	}
	function showSettings() {
		settingsOpen = true;
		historyOpen = false;
	}
</script>

<svelte:window onkeydown={event => event.key === 'Escape' && cityPick?.resolve()} />

<main
	class="game-shell"
	class:choosing-tickets={choosingTickets}
	class:reduced-motion={reduceMotion}
	class:portrait-board={portraitBoard}
	style:--board-aspect={boardArt(map.id).aspect}
	style:--train-card-width={`${trainCardWidth}px`}
>
	<header class="table-header" inert={Boolean(paymentRoute || completionTicket)}>
		<div class="identity"><Brand compact href={preserveDebugId('/')} /><span class="map-edition">{map.name}</span></div>
		<div class="players" role="group" aria-label="Players" style:--players={view.players.length}>
			{#each view.players as player, index (player.id)}
				<PlayerPlaque
					{player}
					viewerId={viewerId ?? ''}
					{index}
					active={openingChoosers.length ? openingChoosers.includes(player) : player.id === activePlayer?.id && !over}
					color={playerColor(player.color, 'ink')}
					completedTickets={player.completedTicketCount}
				>
					{#each uis as ui, uiIndex (uiIndex)}
						{#if ui.PlayerBadge}{@const Badge = ui.PlayerBadge}<Badge {view} {player} />{/if}
					{/each}
				</PlayerPlaque>
			{/each}
		</div>
		<nav class="game-controls" aria-label="Game controls">
			{#if over}
				<button
					onclick={() => {
						settingsOpen = false;
						resultsDismissed = false;
					}}
					aria-label="Show final standings"><TrophyIcon size={21} /></button
				>
			{/if}
			<button
				class:active={historyOpen}
				onclick={() => {
					historyOpen = !historyOpen;
					journalPreview = undefined;
				}}
				aria-label="Open logbook"
				aria-expanded={historyOpen}><BookOpenIcon size={21} /></button
			>
			<button onclick={showSettings} aria-label="Open settings"><GearSixIcon size={21} /></button>
		</nav>
	</header>

	<aside class="journey-sidebar" aria-label="Destination tickets" inert={Boolean(paymentRoute || completionTicket)}>
		<TicketRail
			bind:this={rail}
			bind:previewTicketId
			bind:choosing={choosingTickets}
			{view}
			{uis}
			{controller}
			{status}
			{turnReady}
			{busy}
			marketBusy={animating}
			{mustPass}
			{hoveredCityId}
			celebratingId={completionTicket?.ticket.id}
			pendingCompletionIds={controller.completions}
			{reduceMotion}
			{motionDuration}
			{send}
			{sendMechanic}
			{pickCity}
			onbusy={setBusy}
		/>
	</aside>

	<section class="board-stage" aria-label="Game board" inert={Boolean(paymentRoute || completionTicket)}>
		{#if mechanicPhase}
			<div class="phase-panels">
				{#each uis as ui, uiIndex (uiIndex)}
					{#if ui.PhasePanel}
						{@const Panel = ui.PhasePanel}
						<Panel
							{view}
							send={sendMechanic}
							{pickCity}
							disabled={busy || animating || view.currentPlayerId !== viewerId}
						/>
					{/if}
				{/each}
			</div>
		{/if}
		<GameBoard
			bind:this={board}
			{view}
			{selectedRouteId}
			{highlightedTickets}
			{ticketCityCounts}
			previewedCityId={hoveredCityId}
			oncityhover={previewCity}
			celebratingTicket={Boolean(completionTicket)}
			motionEnabled={!reduceMotion}
			disabled={!turnReady || Boolean(cityPick)}
			pickableCityIds={cityPick?.cityIds}
			oncitypick={cityId => cityPick?.resolve(cityId)}
			onselect={selectRoute}
			landingRouteIds={controller.landingRouteIds}
			arrivingRouteIds={controller.arrivingRouteIds}
			onhover={route => (hoveredRoute = route)}
			{eligibleRouteIds}
			{routeHints}
			{routeHover}
			highlightedRouteId={journalPreview?.routeId}
		/>
		{#if cityPick}
			<button class="cancel-pick" onclick={() => cityPick?.resolve()}><XIcon size={16} /><span>Cancel</span></button>
		{/if}
	</section>

	{#if paymentRoute}
		<RoutePayment
			{view}
			route={paymentRoute}
			{claimOptions}
			startWithExtra={pinnedCard === 'locomotive'}
			{reduceMotion}
			onpreview={payment => (previewPayment = payment)}
			onchoose={payment => {
				if (paymentRoute) void claimRoute(paymentRoute, payment);
			}}
			onclose={() => {
				paymentRoute = undefined;
				selectedRouteId = undefined;
			}}
			extras={uis.some(ui => ui.ClaimOptions) ? claimExtras : undefined}
		/>
		{#snippet claimExtras()}
			{#each uis as ui, uiIndex (uiIndex)}
				{#if ui.ClaimOptions && paymentRoute}
					{@const Options = ui.ClaimOptions}
					<Options {view} route={paymentRoute} value={claimOptions} onchange={value => (claimOptions = value)} />
				{/if}
			{/each}
		{/snippet}
	{/if}

	<footer bind:this={playTray} class="play-tray" inert={Boolean(paymentRoute || completionTicket)}>
		<HandFan
			bind:hoveredCard
			bind:pinnedCard
			hand={displayHand}
			cardWidth={trainCardWidth}
			incomingCard={controller.incomingCard}
			reflowing={controller.handReflowing}
			disabled={busy}
			{motionDuration}
			emphasis={cardEmphasis}
		/>
		<MarketTray
			cards={controller.market}
			departingId={controller.departingMarketId}
			deckCount={view.trainDeckCount}
			canDraw={canDrawFaceUp}
			canDrawDeck={!busy && !animating && isViewerTurn && view.legal.canDrawTrainCards}
			ondraw={drawCard}
			{motionDuration}
		/>
		<div class="route-scoring-reference in-tray" aria-hidden="true"><RouteScoring /></div>
	</footer>

	{#if completionTicket}
		<TicketCelebration
			ticket={completionTicket.ticket}
			from={completionTicket.from}
			ontrace={async () => {
				if (completionTicket) await board?.celebrateTicket(viewShortestTicketConnection(view, completionTicket.ticket));
			}}
			oninsert={async () =>
				(completionTicket && (await rail?.insertCompleted(completionTicket.ticket.id))) || completionTicket!.from}
			ondone={finishTicketCompletion}
		/>
	{/if}

	{#if historyOpen && !paymentRoute}
		<TravelJournal
			{view}
			{reduceMotion}
			onclose={() => {
				historyOpen = false;
				journalPreview = undefined;
			}}
			onpreview={preview => (journalPreview = preview)}
		/>
	{/if}

	<dialog
		bind:this={dialog}
		oncancel={cancelDialog}
		class="decision-dialog"
		class:closing={panelClosing}
		aria-labelledby="decision-title"
	>
		{#if visiblePanel}
			<header class="dialog-heading">
				<h2 id="decision-title">{visiblePanel === 'results' ? 'The final standings' : 'Settings'}</h2>
				<button onclick={closePanel} aria-label="Close panel"><XIcon size={22} /></button>
			</header>
			{#if visiblePanel === 'settings'}
				<div class="settings-list">
					{#if reduceMotion}<p class="dialog-description">Your system’s reduced-motion preference is enabled.</p>{/if}
					{#if ongamespeedchange}<label
							><span><strong>Game pace</strong><small>Time between rival moves</small></span><select
								bind:value={gameSpeed}
								onchange={() => ongamespeedchange?.(gameSpeed)}
								><option value={0}>Relaxed</option><option value={1}>Normal</option><option value={2}>Quick</option
								></select
							></label
						>{/if}
					<p class="rules-note">
						<GameText
							text="On your turn, take two cards, claim one route, or draw destination tickets. A face-up locomotive uses both draws."
						/>
					</p>
				</div>
				<footer class="dialog-footer">
					<a href={preserveDebugId('/')}>Main menu</a>{#if onrestart}<button
							class="quiet"
							disabled={busy}
							onclick={restart}>New game</button
						>{/if}<button class="primary" onclick={closePanel}>Resume</button>
				</footer>
			{:else if visiblePanel === 'results'}
				<FinalStandings {view} />
				<footer class="dialog-footer">
					<a href={preserveDebugId('/')}>Main menu</a>{#if onrestart}<button class="primary" onclick={restart}
							>Play again</button
						>{/if}
				</footer>
			{/if}
		{/if}
	</dialog>
	{#each controller.flights as flight (flight.id)}
		{@const { id, ...rest } = flight}
		<CardFlight {...rest} onfinish={() => controller.land(id)} />
	{/each}
	{#if controller.claimFlight}<ClaimFlight
			{...controller.claimFlight}
			onfinish={() => controller.finishClaimFlight()}
		/>{/if}
	{#if debug}<details class="state-inspector">
			<summary>View inspector</summary>
			<pre>{JSON.stringify(view, null, 2)}</pre>
		</details>{/if}
</main>

<style>
	.game-shell {
		position: relative;
		isolation: isolate;
		display: grid;
		grid-template-columns: 224px minmax(0, 1fr);
		grid-template-rows: 108px minmax(360px, 1fr) 180px;
		gap: 0 6px;
		width: 100%;
		min-width: 768px;
		height: 100svh;
		min-height: 700px;
		padding: 0 24px 18px 8px;
		background: radial-gradient(ellipse at 45% 35%, var(--surface-table-glow), var(--surface-table-edge));
		color: var(--ink-table);
		font-family: var(--font-ui);
	}
	button,
	a {
		-webkit-tap-highlight-color: transparent;
	}
	button {
		color: inherit;
		cursor: pointer;
	}
	button:disabled {
		cursor: default;
	}
	.game-shell :global(button:focus-visible),
	.game-shell :global(a:focus-visible),
	.game-shell :global([tabindex]:focus-visible) {
		outline: 3px solid var(--signal-focus);
		outline-offset: 4px;
	}
	h2,
	p {
		margin: 0;
	}
	h2 {
		font: 700 18px var(--font-ui);
		letter-spacing: -0.015em;
	}
	.table-header {
		grid-column: 1 / -1;
		align-self: start;
		height: 130px;
		position: relative;
		z-index: var(--z-header);
		display: flex;
		align-items: flex-start;
		gap: 18px;
		padding: 20px 0 0 10px;
		min-width: 0;
	}
	.identity {
		display: flex;
		align-items: center;
		flex-shrink: 0;
	}
	.map-edition {
		padding-left: 16px;
		margin-left: 8px;
		border-left: 1px solid var(--border-paper);
		color: var(--ink-faint);
		font-size: 14px;
		white-space: nowrap;
	}
	.players {
		display: flex;
		justify-content: flex-end;
		flex: 1;
		gap: clamp(7px, 0.8vw, 13px);
		margin-top: 14px;
		min-width: 0;
	}
	.game-controls {
		display: flex;
		gap: 5px;
	}
	.game-controls button,
	.dialog-heading > button {
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		border: 1px solid var(--border-paper);
		border-radius: 50%;
		background: var(--surface-paper-light);
		box-shadow: var(--shadow-paper);
		transition:
			transform var(--duration-fast) ease,
			background var(--duration-fast) ease;
	}
	.game-controls button:hover,
	.dialog-heading > button:hover {
		transform: translateY(-2px);
		background: var(--surface-table-glow);
	}
	.journey-sidebar {
		grid-column: 1;
		grid-row: 2 / 4;
		position: relative;
		z-index: var(--z-sidebar);
		width: calc(100% + 64px);
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding: 0 0 18px;
		pointer-events: none;
	}
	.journey-sidebar > :global(*) {
		pointer-events: auto;
	}
	.journey-sidebar > :global(.ticket-collection) {
		pointer-events: none;
	}
	.journey-sidebar > :global(.table-status) {
		width: calc(100% - 28px);
		margin: 0 14px 8px;
		flex-shrink: 0;
	}
	/* A mechanic phase is a short decision, so its panel floats over the board instead of pushing the tickets aside. */
	.phase-panels {
		position: absolute;
		top: 44px;
		left: 28px;
		z-index: var(--z-phase-panel);
		display: grid;
		gap: 10px;
		max-width: 280px;
	}
	.route-scoring-reference.in-tray {
		display: none;
		width: 196px;
	}
	.cancel-pick {
		position: absolute;
		top: 14px;
		left: 50%;
		z-index: 5;
		display: inline-flex;
		gap: 6px;
		align-items: center;
		padding: 7px 14px;
		border: 1px solid var(--border-paper-strong);
		border-radius: 999px;
		background: var(--surface-ticket);
		color: var(--ink-paper);
		font: 600 0.9rem var(--font-serif);
		box-shadow: 0 3px 10px #3a2f2240;
		transform: translateX(-50%);
	}
	/* The player plaques hang below the header row; the board starts under them so northern cities stay visible. */
	.board-stage {
		grid-column: 2;
		grid-row: 2;
		position: relative;
		min-width: 0;
		min-height: 0;
		padding-top: 22px;
		overflow: visible;
	}
	.play-tray {
		pointer-events: none;
		grid-column: 2;
		grid-row: 3;
		display: grid;
		grid-template-columns: minmax(0, 1fr) max-content;
		gap: 12px;
		min-width: 0;
		margin: -30px 0 0 -14px;
		z-index: var(--z-tray);
		align-items: start;
	}

	.decision-dialog {
		position: fixed;
		margin: auto 24px auto auto;
		width: 380px;
		max-width: calc(100vw - 32px);
		max-height: calc(100svh - 32px);
		overflow-y: auto;
		padding: 25px;
		border: 1px solid var(--border-paper-strong);
		border-radius: 5px 8px 4px 5px;
		background: var(--surface-ticket-aged);
		transform: rotate(-0.4deg);
		color: var(--ink-table);
		box-shadow: var(--shadow-dialog);
	}
	.decision-dialog::backdrop {
		background: #182f3724;
		transition: background 180ms;
	}
	.decision-dialog.closing::backdrop {
		background: transparent;
	}
	@starting-style {
		.decision-dialog[open]::backdrop {
			background: transparent;
		}
	}
	.dialog-heading {
		display: flex;
		gap: 12px;
		justify-content: space-between;
		align-items: flex-start;
	}
	.dialog-heading h2 {
		font-size: 25px;
		line-height: 1.15;
		letter-spacing: -0.025em;
	}
	.dialog-heading > button {
		flex-shrink: 0;
	}
	.dialog-description {
		margin: 14px 0 20px;
		font-size: 12px;
		line-height: 1.6;
		color: var(--ink-faint);
	}
	.dialog-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		margin-top: 22px;
		padding-top: 18px;
		border-top: 1px solid var(--border-paper);
		font-size: 11px;
	}
	.primary,
	.quiet {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		border: 0;
		border-radius: 5px;
		padding: 12px 16px;
		font-size: 12px;
		font-weight: 700;
	}
	.primary {
		background: var(--action-primary);
		color: var(--ink-on-dark);
		box-shadow: 0 3px 5px #142b3526;
	}
	.primary:hover {
		background: var(--action-primary-hover);
	}
	.primary:disabled {
		opacity: 0.4;
	}
	.quiet {
		padding: 10px 0;
		background: none;
		color: var(--ink-paper-muted);
	}
	.dialog-footer a {
		color: var(--ink-paper-muted);
		text-underline-offset: 4px;
	}
	.settings-list {
		display: grid;
		gap: 20px;
		padding-top: 25px;
	}
	.settings-list label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
	}
	.settings-list strong {
		font-size: 14px;
	}
	.settings-list small {
		display: block;
		margin-top: 4px;
		font-size: 11px;
		line-height: 1.4;
		color: var(--ink-faint);
	}
	.settings-list select {
		padding: 8px;
		border: 1px solid var(--border-field);
		border-radius: 4px;
		background: var(--surface-field);
		color: var(--ink-table);
	}
	.rules-note {
		padding-top: 18px;
		border-top: 1px solid var(--border-paper);
		font-size: 12px;
		line-height: 1.7;
		color: var(--ink-faint);
	}
	.state-inspector {
		position: fixed;
		bottom: 0;
		left: 5px;
		z-index: var(--z-inspector);
		padding: 3px 6px;
		background: #f5efdde8;
		font-size: 9px;
	}
	.state-inspector pre {
		max-height: 50vh;
		max-width: 90vw;
		overflow: auto;
	}
	/* The sheet widens over the board instead of resizing the grid, which would relayout the board every frame. */
	.choosing-tickets .journey-sidebar {
		/* Deals of five tickets reach down past the hand, which must not cover the offer. */
		z-index: var(--z-choosing);
		width: calc(100% + 78px);
	}
	.table-header {
		animation: arrive-top 620ms var(--ease-paper) both;
	}
	.board-stage {
		animation: arrive-board 900ms var(--ease-paper) 80ms both;
	}
	.journey-sidebar {
		animation: arrive-left 700ms var(--ease-paper) 150ms both;
	}
	.play-tray {
		animation: arrive-bottom 750ms var(--ease-paper) 200ms both;
	}
	@keyframes arrive-top {
		from {
			opacity: 0;
			transform: translateY(-50px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
	@keyframes arrive-left {
		from {
			opacity: 0;
			transform: translateX(-90px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}
	@keyframes arrive-bottom {
		from {
			opacity: 0;
			transform: translateY(100px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
	@keyframes arrive-board {
		from {
			opacity: 0;
			transform: translate(110px, 30px);
		}
		to {
			opacity: 1;
			transform: translate(0, 0);
		}
	}

	@media (min-width: 1400px) {
		.game-shell {
			grid-template-rows: 108px minmax(380px, 1fr) 190px;
		}
	}
	@media (max-width: 1250px) {
		.map-edition {
			display: none;
		}
		.players {
			gap: 12px;
		}
		.game-shell {
			padding-right: 16px;
		}
		.journey-sidebar {
			width: 254px;
		}
		.choosing-tickets .journey-sidebar {
			width: calc(100% + 22px);
		}
	}
	@media (max-width: 1100px) {
		.table-header {
			height: 163px;
			padding-top: 0;
			display: grid;
			grid-template-columns: 1fr auto;
			grid-template-rows: 48px 99px;
			gap: 0 12px;
		}
		.players {
			grid-row: 2;
			grid-column: 1 / -1;
			justify-content: space-between;
			margin-top: 18px;
		}
		.game-controls {
			grid-column: 2;
			grid-row: 1;
		}
		.journey-sidebar {
			padding-top: 20px;
		}
		.game-shell {
			grid-template-rows: 150px minmax(330px, 1fr) 170px;
			min-height: 768px;
		}
		.play-tray {
			grid-template-columns: minmax(0, 1fr) max-content;
			margin-top: -20px;
		}
	}
	@media (max-width: 1100px) and (orientation: portrait) {
		.game-shell {
			grid-template-columns: 242px minmax(0, 1fr);
			grid-template-rows: 150px 430px minmax(300px, 1fr);
			min-height: 1024px;
			padding: 0 14px 16px 6px;
		}
		.journey-sidebar {
			grid-column: 1;
			grid-row: 2 / 4;
			width: calc(100% + 18px);
		}
		.board-stage {
			grid-column: 2;
			grid-row: 2;
			align-self: start;
			height: 430px;
		}
		.play-tray {
			grid-column: 2;
			grid-row: 3;
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: 154px auto;
			margin: -20px 0 0;
			gap: 4px;
		}
	}

	/* Tall boards get a column as wide as the board at full table height; the hand and market take the rest. */
	.game-shell.portrait-board {
		grid-template-columns:
			224px min(calc((100svh - 150px) * var(--board-aspect) + 80px), 52vw, calc(100vw - 660px))
			minmax(400px, 1fr);
	}
	/* Keeps the board's west edge clear of the overlapping ticket column. */
	.portrait-board .board-stage {
		grid-row: 2 / 4;
		padding-left: 48px;
	}
	.portrait-board .play-tray {
		grid-column: 3;
		grid-row: 2 / 4;
		grid-template-columns: minmax(0, 1fr);
		align-content: center;
		gap: 36px;
		margin: 0 0 0 8px;
	}
	@media (max-width: 1100px) and (orientation: portrait) {
		.game-shell.portrait-board {
			grid-template-columns: 242px minmax(0, 1fr);
			grid-template-rows: 150px minmax(0, 1fr) auto;
		}
		.portrait-board .board-stage {
			grid-row: 2;
			align-self: stretch;
			height: auto;
			padding-left: 0;
		}
		.portrait-board .play-tray {
			grid-column: 2;
			grid-row: 3;
			gap: 4px;
			margin: -20px 0 0;
		}
		/* Wide boards span the table on a portrait tablet, at the height their shape needs. */
		.game-shell:not(.portrait-board) {
			grid-template-rows: 150px auto minmax(0, 1fr);
		}
		.game-shell:not(.portrait-board) .board-stage {
			grid-column: 1 / -1;
			height: calc((100vw - 60px) / var(--board-aspect) + 56px);
		}
		.game-shell:not(.portrait-board) .journey-sidebar {
			grid-row: 3;
		}
		/* Under a full-width board an offer of four or five tickets would run off the screen in one column; the sheet
		   spreads across the table instead, over the hand and market that cannot be used while choosing. */
		.game-shell:not(.portrait-board).choosing-tickets .journey-sidebar {
			width: calc(100vw - 32px);
		}
		.game-shell:not(.portrait-board).choosing-tickets .journey-sidebar > :global(.table-status) {
			width: 214px;
		}
		.game-shell:not(.portrait-board) .play-tray .in-tray {
			display: block;
			justify-self: end;
			margin: 8px 6px 0 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		*,
		*::before,
		*::after {
			transition: none !important;
			animation: none !important;
		}
	}
</style>
