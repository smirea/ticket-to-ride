<script lang="ts">
	import { page } from '$app/state';
	import GameScreen from '$lib/game/GameScreen.svelte';
	import { preserveDebugId } from '$lib/session/storage';
	import {
		commandFor,
		createDebugClaimScenario,
		createDebugFinalRoundScenario,
		createDebugFinalScenario,
		createDebugMidGame,
		createDebugTicketScenario,
		createGame,
		createGameSession,
		findGameMap,
		getGameMap,
		parseSave,
		projectCuesForViewer,
		setHand,
		step,
		toSave,
		TRAIN_CARDS,
		viewFor,
		type AnimationCue,
		type ClientCommand,
		type Command,
		type GameSession,
		type GameState,
		type TrainCard,
		type TrainHand,
	} from '@repo/game';
	import { untrack } from 'svelte';

	const usa = getGameMap('usa');
	// ?map=<id>&players=<n>&turns=<n> shows that map after bots have played; the other scenarios are USA-only.
	const params = page.url.searchParams;
	const debugMap = findGameMap(params.get('map') ?? '');
	let session: GameSession = createGameSession({
		state: debugMap ? debugMapGame(debugMap.id) : createDebugClaimScenario(),
	});
	let viewerId = $state('player');
	let view = $state.raw(untrack(() => viewFor(session.state, viewerId)));
	let cues = $state.raw<readonly AnimationCue[]>([]);
	let cueVersion = $state(0);
	let error = $state('');
	let scenario = $state(0);

	$effect(() => {
		const id = viewerId;
		untrack(() => (view = viewFor(session.state, id)));
	});

	// &hand=blue:4,locomotive:2 replaces the viewer's hand, to stage a payment without hunting for a seed.
	function debugMapGame(mapId: string): GameState {
		const next = createDebugMidGame(
			mapId,
			Number(params.get('players') ?? Math.max(...getGameMap(mapId).players)),
			Number(params.get('turns') ?? 40),
		);
		const hand = params.get('hand');
		if (!hand) return next;
		const wanted: Partial<TrainHand> = {};
		for (const entry of hand.split(',')) {
			const [card, count] = entry.split(':') as [TrainCard, string];
			if ((TRAIN_CARDS as readonly string[]).includes(card)) wanted[card] = Number(count);
		}
		return edit(next, draft => setHand(draft, draft.players[0]!.id, wanted));
	}

	function dispatch(cmd: Command) {
		const result = session.dispatch(cmd);
		if (!result.ok) {
			error = result.error;
			return false;
		}
		error = '';
		view = viewFor(session.state, viewerId);
		cues = projectCuesForViewer(result.cues, viewerId);
		cueVersion += 1;
		return true;
	}

	function send(cmd: ClientCommand) {
		return dispatch(commandFor(viewerId, cmd));
	}

	// Debug positions are edited freely; they need not keep every card accounted for.
	function edit(base: GameState, recipe: (draft: GameState) => void): GameState {
		const copy = structuredClone(base);
		recipe(copy);
		return copy;
	}

	function routeBetween(a: string, b: string) {
		return usa.routes.find(
			route => (route.cityA === a && route.cityB === b) || (route.cityA === b && route.cityB === a),
		)!;
	}

	function resetSetupScenario() {
		loadScenario(createGame({ seed: 'debug-setup', humanName: 'Debug player', botCount: 1 }));
	}

	function fullTable(): GameState {
		let next = createGame({ seed: 'full-table-layout', humanName: 'You', botCount: 4 });
		for (const [playerId, offer] of Object.entries(next.openingTicketOffers)) {
			const result = step(next, { type: 'keep-opening-tickets', playerId, ticketIds: offer.slice(0, 2) });
			if (result.ok) next = result.state;
		}
		return edit(next, draft => {
			draft.players[0]!.tickets = usa.tickets.slice(0, 12).map(ticket => ticket.id);
			draft.destinationDeck = draft.destinationDeck.filter(
				id => !draft.players.some(player => player.tickets.includes(id)),
			);
			setHand(draft, 'player', Object.fromEntries(TRAIN_CARDS.map(card => [card, card === 'locomotive' ? 2 : 4])));
		});
	}

	function loadTrainFleet() {
		const paths = [
			[
				['portland', 'san-francisco'],
				['san-francisco', 'los-angeles'],
				['los-angeles', 'phoenix'],
			],
			[
				['helena', 'duluth'],
				['duluth', 'chicago'],
			],
			[
				['el-paso', 'houston'],
				['houston', 'new-orleans'],
			],
			[
				['chicago', 'pittsburgh'],
				['pittsburgh', 'new-york'],
			],
			[
				['new-orleans', 'miami'],
				['atlanta', 'miami'],
			],
		];
		loadScenario(
			edit(fullTable(), draft => {
				paths.forEach((pairs, playerIndex) => {
					for (const [a, b] of pairs) {
						const route = routeBetween(a!, b!);
						draft.claimedRoutes[route.id] = draft.players[playerIndex]!.id;
						draft.players[playerIndex]!.trains -= route.length;
						draft.players[playerIndex]!.score += usa.rules.routeScores[route.length]!;
					}
				});
				draft.players[0]!.tickets = ['portland-phoenix', 'chicago-santa-fe'];
			}),
		);
	}

	function loadMarketReset() {
		loadScenario(
			edit(createDebugClaimScenario(), draft => {
				draft.faceUpTrainCards = ['locomotive', 'red', 'locomotive', 'blue', 'black'];
				draft.trainDeck.push('locomotive');
			}),
		);
	}

	function loadStampScenario() {
		loadScenario(
			edit(createDebugClaimScenario(), draft => {
				draft.players[0]!.tickets = ['chicago-santa-fe', 'portland-phoenix'];
				for (const [a, b] of [
					['portland', 'san-francisco'],
					['los-angeles', 'phoenix'],
				]) {
					draft.claimedRoutes[routeBetween(a!, b!).id] = 'player';
				}
				draft.players[0]!.trains = 37;
				draft.players[0]!.score = 14;
			}),
		);
	}

	function loadAtlasScenario() {
		loadScenario(
			edit(createDebugClaimScenario(), draft => {
				draft.players[0]!.tickets = ['portland-phoenix', 'chicago-santa-fe'];
				setHand(draft, 'player', { red: 4, yellow: 2, blue: 3, locomotive: 1 });
				draft.players[0]!.score = 24;
				draft.players[0]!.trains = 32;
				draft.players[1]!.score = 18;
				draft.players[1]!.trains = 35;
				draft.faceUpTrainCards = ['blue', 'white', 'red', 'locomotive', 'black'];
			}),
		);
	}

	function loadScenario(next: GameState) {
		session = createGameSession({ state: next });
		viewerId = 'player';
		view = viewFor(session.state, viewerId);
		cues = [];
		error = '';
		scenario += 1;
	}

	// For `bun run shot --eval`: read the state, edit it, load it back, e.g. to stage a mechanic's UI.
	Object.assign(window, {
		debugGame: {
			state: () => toSave(session).state,
			// Takes a state, or a save that `parseSave` checks first.
			load: (value: GameState | { version: number; state: GameState }) =>
				loadScenario('state' in value ? parseSave(value).state : structuredClone(value)),
			send: (cmd: Command | ClientCommand) => ('playerId' in cmd ? dispatch(cmd) : send(cmd)),
			// Clicks a route on the board like a player, which opens the payment chooser when it needs one.
			claim(routeId: string) {
				const route = document.getElementById(`route-${routeId}`);
				route?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
				route?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			},
		},
	});
</script>

<svelte:head>
	<title>Game Debugger — Ticket to Travel</title>
</svelte:head>

<div class="debug-page">
	<details class="debug-toolbar">
		<summary>Debug</summary>
		<nav aria-label="Debug controls">
			<a href={preserveDebugId('/')}>Home</a>
			<div class="controls">
				<label>
					Viewer
					<select bind:value={viewerId}>
						{#each view.players as player (player.id)}
							<option value={player.id}>{player.name}</option>
						{/each}
					</select>
				</label>
				<button type="button" onclick={loadAtlasScenario}>Atlas preview</button>
				<button type="button" onclick={() => loadScenario(fullTable())}>Full table</button>
				<button type="button" onclick={loadTrainFleet}>Train fleet</button>
				<button type="button" onclick={() => loadScenario(createDebugClaimScenario())}>Claim scenario</button>
				<button type="button" onclick={loadStampScenario}>Ticket stamp</button>
				<button type="button" onclick={loadMarketReset}>Market reset</button>
				<button type="button" onclick={() => loadScenario(createDebugTicketScenario())}>Ticket draw</button>
				<button type="button" onclick={() => loadScenario(createDebugFinalRoundScenario())}>Final round</button>
				<button type="button" onclick={() => loadScenario(createDebugFinalScenario())}>Results</button>
				<button type="button" onclick={resetSetupScenario}>Setup scenario</button>
			</div>
			{#if error}<p role="alert">{error}</p>{/if}
		</nav>
	</details>
	{#key `${scenario}:${viewerId}`}
		<GameScreen {view} {cues} {cueVersion} {send} onrestart={resetSetupScenario} debug />
	{/key}
</div>

<style>
	.debug-page {
		min-height: 100svh;
		background: #07151b;
	}

	.debug-toolbar,
	nav,
	.controls,
	label {
		display: flex;
		align-items: center;
	}

	.debug-toolbar {
		position: fixed;
		top: 0.35rem;
		left: 50%;
		z-index: 40;
		transform: translateX(-50%);
	}

	.debug-toolbar summary {
		list-style: none;
		border: 1px solid rgb(255 255 255 / 0.18);
		border-radius: 999px;
		padding: 0.25rem 0.55rem;
		background: rgb(8 17 22 / 0.72);
		color: #dce6e3;
		font-size: 0.6rem;
		font-weight: 800;
		cursor: pointer;
		text-align: center;
	}

	.debug-toolbar[open] {
		align-items: center;
		flex-direction: column;
	}

	nav {
		justify-content: space-between;
		gap: 0.55rem;
		margin-top: 0.3rem;
		border: 1px solid rgb(255 255 255 / 0.16);
		border-radius: 999px;
		padding: 0.3rem 0.4rem;
		background: rgb(8 17 22 / 0.86);
		box-shadow: 0 0.65rem 1.6rem rgb(0 0 0 / 0.24);
		backdrop-filter: blur(12px);
		color: #dce6e3;
		font-size: 0.68rem;
		font-weight: 700;
	}

	.controls,
	label {
		gap: 0.5rem;
	}

	nav a {
		padding-inline: 0.35rem;
		color: inherit;
		text-decoration: none;
	}

	nav p {
		margin: 0;
		color: #ffb5a8;
	}

	button,
	select {
		border: 1px solid rgb(255 255 255 / 0.2);
		border-radius: 999px;
		padding: 0.3rem 0.55rem;
		background: #14232a;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
</style>
