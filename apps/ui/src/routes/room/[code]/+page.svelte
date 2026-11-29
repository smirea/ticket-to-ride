<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Brand from '$lib/game/Brand.svelte';
	import GameText from '$lib/game/GameText.svelte';
	import GameScreen from '$lib/game/GameScreen.svelte';
	import { playerPortraitAssets } from '$lib/game/assets';
	import { playerColor as railwayColor } from '$lib/design/tokens';
	import { fly } from 'svelte/transition';
	import { RoomActionOutbox } from '$lib/session/outbox';
	import {
		abandonRoom,
		getRoom,
		getStoredPlayerId,
		hasSessionCredentials,
		leaveRoom as leaveRoomRequest,
		loadPlayerProfile,
		normalizeRoomCode,
		preserveDebugId,
		removeRoomPlayer,
		RoomApiError,
		savePlayerProfile,
		setRoomReady,
		startRoom,
		submitRoomAction,
		updateRoomSettings,
	} from '$lib/session/room-client';
	import { openRoomStream, type RoomStream, type RoomStreamStatus } from '$lib/session/room-stream';
	import { debugId, keyValueStore } from '$lib/session/storage';
	import { DEFAULT_MAP_ID, getGameMap, type AnimationCue, type ClientCommand } from '@repo/game';
	import type { MaxPlayers, RoomPlayer, RoomSnapshot } from '@repo/shared/protocol';
	import { boardArt } from '$lib/maps';
	import MapAtlas from '$lib/maps/MapAtlas.svelte';
	import MapDetails from '$lib/maps/MapDetails.svelte';
	import { onMount } from 'svelte';

	type PendingCommand = 'ready' | 'settings' | 'start' | 'leave' | 'remove' | 'abandon' | 'action' | null;
	// A move's own response waits this long for the stream to bring the same revision with its animation cues.
	const STREAM_GRACE_MS = 1500;

	const roomCode = normalizeRoomCode(page.params.code ?? '');
	// Custom seeds are a debugging aid: the form offers one only on ?debug=1 or a ?DEBUG_ID= tab.
	const debugTools = page.url.searchParams.get('debug') === '1' || debugId() !== null;

	let lobbyHref = $state('/lobby');
	let room = $state.raw<RoomSnapshot | null>(null);
	let cues = $state.raw<readonly AnimationCue[]>([]);
	let cueVersion = $state(0);
	let connection = $state<RoomStreamStatus>('connecting');
	let pending = $state<PendingCommand>(null);
	let error = $state('');
	let notice = $state('');
	let settingsMaxPlayers = $state<number>(5);
	let settingsMapId = $state(DEFAULT_MAP_ID);
	let settingsSeed = $state('');
	let mapDialog = $state<HTMLDialogElement>();
	const settingsMap = $derived(getGameMap(settingsMapId));
	const roomMap = $derived(getGameMap(room?.settings.mapId ?? DEFAULT_MAP_ID));
	let copied = $state(false);
	let slowAction = $state(false);
	let stream: RoomStream | undefined;
	let outbox: RoomActionOutbox | undefined;
	let unconfirmedMove = $state(false);
	let retriedOnLoad = false;
	let waiters: { revision: number; resolve: () => void }[] = [];

	const viewer = $derived(room?.players.find(player => player.id === room?.viewerId));
	const activePlayers = $derived(room?.players.filter(player => player.status === 'active') ?? []);
	const isHost = $derived(Boolean(room && room.hostId === room.viewerId));
	const allReady = $derived(activePlayers.length >= 2 && activePlayers.every(player => player.ready));
	const canStart = $derived(Boolean(room?.phase === 'lobby' && isHost && allReady && !pending));
	const game = $derived(room?.game ?? null);

	onMount(() => {
		lobbyHref = preserveDebugId('/lobby');
		if (!hasSessionCredentials()) {
			connection = 'closed';
			error = 'Join this room from the lobby first.';
			return;
		}
		outbox = new RoomActionOutbox(
			request => submitRoomAction(roomCode, request),
			keyValueStore('session'),
			`ticket-to-ride:pending-action:${getStoredPlayerId()}:${roomCode}`,
		);
		unconfirmedMove = outbox.pending;
		connect();
		const online = () => stream?.reconnect();
		const offline = () => (connection = 'offline');
		window.addEventListener('online', online);
		window.addEventListener('offline', offline);
		return () => {
			stream?.close();
			for (const waiter of waiters) waiter.resolve();
			window.removeEventListener('online', online);
			window.removeEventListener('offline', offline);
		};
	});

	function connect() {
		stream?.close();
		error = '';
		stream = openRoomStream(roomCode, {
			onupdate(next, nextCues) {
				applyRoom(next, nextCues);
				if (!outbox?.pending) error = '';
				if (outbox?.pending && !retriedOnLoad) {
					retriedOnLoad = true;
					void retryMove();
				}
			},
			onstatus(status) {
				connection = status;
				if (status === 'closed' && !error) notice = 'This room has closed.';
			},
			onrefused(cause) {
				error =
					cause.status === 401
						? 'Your session has ended. Join the room again from the lobby.'
						: cause.message || 'This room is not available to you.';
			},
			onresync() {
				void getRoom(roomCode)
					.then(next => applyRoom(next))
					.catch(() => {});
			},
		});
	}

	/** Shows a newer room. Only stream updates carry cues; a response is a fallback when the stream is late. */
	function applyRoom(next: RoomSnapshot, nextCues?: readonly AnimationCue[]) {
		if (room && next.revision < room.revision) return;
		const fresh = !room || next.revision > room.revision;
		const wasReady = viewer?.ready;
		room = next;
		if (fresh) {
			cues = nextCues ?? [];
			cueVersion += 1;
		}
		waiters = waiters.filter(waiter => {
			if (waiter.revision > next.revision) return true;
			waiter.resolve();
			return false;
		});
		const mine = next.players.find(player => player.id === next.viewerId);
		if (wasReady && next.phase === 'lobby' && !mine?.ready) notice = 'The table changed. Please ready up again.';
		const savedProfile = loadPlayerProfile();
		if (mine && (savedProfile?.name !== mine.name || savedProfile.color !== mine.color)) {
			savePlayerProfile({ name: mine.name, color: mine.color });
		}
		if (pending !== 'settings') {
			settingsMaxPlayers = next.settings.maxPlayers;
			settingsMapId = next.settings.mapId;
		}
	}

	// Resolves once the room shows `next`'s revision: from the stream, with its cues, or from `next` after a grace period.
	function settle(next: RoomSnapshot): Promise<void> {
		if (room && room.revision >= next.revision) return Promise.resolve();
		if (connection !== 'live') {
			applyRoom(next);
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const timer = setTimeout(() => applyRoom(next), STREAM_GRACE_MS);
			waiters.push({
				revision: next.revision,
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
			});
		});
	}

	$effect(() => {
		slowAction = false;
		if (pending !== 'action') return;
		const timer = setTimeout(() => (slowAction = true), 700);
		return () => clearTimeout(timer);
	});
	async function copyCode() {
		try {
			await navigator.clipboard.writeText(roomCode);
			copied = true;
		} catch {
			notice = 'Select the room code to copy it.';
		}
	}
	function reconnect() {
		notice = 'Reconnecting to the room…';
		connect();
	}

	async function runCommand(
		command: Exclude<PendingCommand, 'action' | null>,
		operation: () => Promise<RoomSnapshot | null>,
	): Promise<RoomSnapshot | null | undefined> {
		if (pending) return undefined;
		pending = command;
		error = '';
		notice = '';
		try {
			const next = await operation();
			if (next) applyRoom(next);
			return next;
		} catch (cause) {
			error = messageFrom(cause);
			return undefined;
		} finally {
			pending = null;
		}
	}

	async function toggleReady() {
		if (!viewer) return;
		const nextReady = !viewer.ready;
		await runCommand('ready', () => setRoomReady(roomCode, nextReady));
		notice = '';
	}

	async function saveSettings(event: SubmitEvent) {
		event.preventDefault();
		const seed = settingsSeed.trim();
		const next = await runCommand('settings', () =>
			updateRoomSettings(roomCode, {
				mapId: settingsMapId,
				maxPlayers: settingsMaxPlayers as MaxPlayers,
				...(debugTools && seed ? { debugSeed: seed } : {}),
			}),
		);
		if (next) {
			settingsMaxPlayers = next.settings.maxPlayers;
			settingsMapId = next.settings.mapId;
			notice = 'Room settings saved. Everyone must ready up again.';
		}
	}

	async function startGame() {
		const next = await runCommand('start', () => startRoom(roomCode));
		if (next) notice = 'The game has started.';
	}

	async function leaveRoom() {
		const next = await runCommand('leave', () => leaveRoomRequest(roomCode));
		if (next !== undefined) await goto(lobbyHref);
	}

	async function removePlayer(player: RoomPlayer) {
		if (!window.confirm(`Remove ${player.name} from the table?`)) return;
		await runCommand('remove', () => removeRoomPlayer(roomCode, player.id));
	}

	async function abandonGame() {
		if (!window.confirm('Abandon this live game for every player? This cannot be undone.')) return;
		const next = await runCommand('abandon', () => abandonRoom(roomCode));
		if (next) notice = 'The game was abandoned.';
	}

	function send(cmd: ClientCommand) {
		if (!outbox || !room) return false;
		const revision = room.revision;
		return runMove(() => outbox!.submit(cmd, revision));
	}

	async function retryMove() {
		if (!outbox?.pending) return false;
		return runMove(() => outbox!.retry());
	}

	async function runMove(operation: () => Promise<{ room: RoomSnapshot }>) {
		if (pending) return false;
		pending = 'action';
		error = '';
		try {
			const response = await operation();
			await settle(response.room);
			return true;
		} catch (cause) {
			error = messageFrom(cause);
			try {
				applyRoom(await getRoom(roomCode));
			} catch {}
			return false;
		} finally {
			unconfirmedMove = outbox?.pending ?? false;
			pending = null;
		}
	}

	function messageFrom(cause: unknown): string {
		if (cause instanceof RoomApiError && cause.status === 401)
			return 'Your session has ended. Join again from the lobby.';
		return cause instanceof Error ? cause.message : 'The room request failed.';
	}

	function playerColor(player: RoomPlayer): string {
		return railwayColor(player.color, 'ink');
	}

	function connectionLabel(): string {
		if (connection === 'live') return 'Live';
		if (connection === 'connecting') return 'Connecting';
		if (connection === 'retrying') return 'Reconnecting';
		if (connection === 'offline') return 'Offline';
		return 'Closed';
	}
</script>

<svelte:head>
	<title>Room {roomCode} — Ticket to Travel</title>
</svelte:head>

{#if (room?.phase === 'playing' || room?.finishedReason === 'game-over') && game}
	<div class="live-room">
		<details class="game-room-menu">
			<summary aria-label={`Room ${room.code} controls — ${connectionLabel()}`}>
				<i class:live={connection === 'live'} class:warning={connection !== 'live'}></i>
				<span aria-hidden="true">•••</span>
			</summary>
			<div class="game-room-popover">
				<div class="room-title">
					<span>Room</span>
					<strong>{room.code}</strong>
				</div>
				<div
					class="connection"
					class:live={connection === 'live'}
					class:warning={connection !== 'live'}
					role="status"
					aria-live="polite"
				>
					<i></i>
					<span>{connectionLabel()}</span>
				</div>
				<div class="game-room-actions">
					<a href={lobbyHref}>Lobby</a>
					{#if connection !== 'live'}
						<button type="button" class="small-button" onclick={reconnect}>Reconnect</button>
					{/if}
					{#if room.phase === 'playing'}
						<button type="button" class="danger-link" disabled={Boolean(pending)} onclick={abandonGame}
							>Abandon game</button
						>
					{:else}
						<button type="button" class="small-button" disabled={Boolean(pending)} onclick={leaveRoom}
							>Leave room</button
						>
					{/if}
				</div>
			</div>
		</details>
		{#if error || unconfirmedMove || slowAction || connection !== 'live'}
			<div
				class:error={Boolean(error)}
				class="game-message"
				role="status"
				aria-live="polite"
				transition:fly={{ y: -8, duration: 180 }}
			>
				<GameText
					text={error ||
						(pending === 'action'
							? 'Sending your move…'
							: connection === 'closed'
								? notice || 'This room has closed.'
								: `${connectionLabel()}…`)}
				/>
				{#if unconfirmedMove}<button type="button" class="small-button" disabled={Boolean(pending)} onclick={retryMove}
						>Retry unconfirmed move</button
					>{/if}
			</div>
		{/if}
		<GameScreen view={game} {cues} {cueVersion} {send} />
	</div>
{:else}
	<main class="room-page">
		<nav>
			<Brand compact href={preserveDebugId('/')} />
			<a class="lobby-link" href={lobbyHref}>← Lobby</a>
			<div
				class="connection"
				class:live={connection === 'live'}
				class:warning={connection !== 'live'}
				role="status"
				aria-live="polite"
			>
				<i></i>
				<span>{connectionLabel()}</span>
			</div>
		</nav>

		{#if !room}
			<section class="loading-card">
				<div class="signal" class:warning={connection !== 'connecting'} aria-hidden="true"></div>
				<p>{connection === 'connecting' ? 'Joining room' : 'Room unavailable'}</p>
				<h1>{roomCode}</h1>
				<span>{error || 'Preparing your table…'}</span>
				<div class="loading-actions">
					<button type="button" onclick={reconnect} disabled={!hasSessionCredentials()}>Try again</button>
					<a href={lobbyHref}>Return to lobby</a>
				</div>
			</section>
		{:else if room.phase === 'lobby'}
			<header class="room-heading">
				<div>
					<p>Your table</p>
					<h1>{room.code}</h1>
					<button class="copy-code" onclick={copyCode}>{copied ? 'Copied' : 'Copy room code'}</button>
				</div>
				<div class="occupancy">
					<strong>{activePlayers.length}/{room.settings.maxPlayers}</strong>
					<span>players</span>
				</div>
			</header>

			{#if error || notice}
				<div class:error={Boolean(error)} class="room-message" role="status" aria-live="polite">
					{error || notice}
				</div>
			{/if}

			<section class="lobby-grid">
				<div class="roster panel">
					<div class="panel-heading">
						<div>
							<h2>Fellow travelers</h2>
						</div>
						<span>{activePlayers.filter(player => player.ready).length} ready</span>
					</div>

					<div class="player-list">
						{#each room.players as player (player.id)}
							<article
								class:inactive={player.status !== 'active'}
								class="room-player"
								style:--traveler-color={playerColor(player)}
							>
								<img class="player-portrait" src={playerPortraitAssets[player.color]} alt="" draggable="false" />
								<div>
									<strong>{player.name}</strong>
									<span
										>{player.id === room.viewerId ? 'You' : ''}{player.id === room.hostId
											? player.id === room.viewerId
												? ' · Host'
												: 'Host'
											: ''}</span
									>
								</div>
								<span class:ready={player.ready} class:inactive-badge={player.status !== 'active'} class="ready-badge">
									{player.status !== 'active' ? player.status : player.ready ? 'Ready' : 'Waiting'}
								</span>
								{#if isHost && player.id !== room.viewerId}
									<button
										type="button"
										class="remove-player"
										aria-label={`Remove ${player.name}`}
										title={`Remove ${player.name}`}
										disabled={Boolean(pending)}
										onclick={() => removePlayer(player)}>×</button
									>
								{/if}
							</article>
						{/each}
						{#each Array(Math.max(0, room.settings.maxPlayers - activePlayers.length)) as _, index (index)}
							<div class="empty-seat"><span>{activePlayers.length + index + 1}</span> An open seat</div>
						{/each}
					</div>

					<div class="ready-actions">
						<button
							type="button"
							class:ready={viewer?.ready}
							disabled={!viewer || Boolean(pending)}
							onclick={toggleReady}
						>
							{pending === 'ready' ? 'Updating…' : viewer?.ready ? 'Not ready' : 'Ready up'}
						</button>
						{#if isHost}
							<button type="button" class="start" disabled={!canStart} onclick={startGame}>
								{pending === 'start' ? 'Starting…' : 'Start game'}
							</button>
						{/if}
					</div>
					{#if isHost && !allReady}
						<p class="start-help">
							{activePlayers.length < 2 ? 'At least two players are required.' : 'Every player must be ready to start.'}
						</p>
					{/if}
				</div>

				<aside class="settings panel">
					<div class="panel-heading">
						<div class="room-map">
							<img src={boardArt(roomMap.id).flag} alt="" />
							<h2>{roomMap.name}</h2>
						</div>
						{#if room.settings.customSeed}<span class="seed-badge">Custom seed</span>{/if}
					</div>

					{#if isHost}
						<form onsubmit={saveSettings}>
							<label>
								<span>Map</span>
								<button
									type="button"
									class="map-choice"
									disabled={Boolean(pending)}
									onclick={() => mapDialog?.showModal()}
									><img src={boardArt(settingsMapId).flag} alt="" />{settingsMap.name}<span>Change</span></button
								>
							</label>
							<label>
								<span>Seats at the table</span>
								<select bind:value={settingsMaxPlayers} disabled={Boolean(pending)}>
									{#each settingsMap.players as seats (seats)}
										<option value={seats}>{seats} players</option>
									{/each}
								</select>
							</label>
							{#if debugTools}
								<details class="advanced-settings">
									<summary>Debug</summary><label>
										<span>Debug seed</span><input
											bind:value={settingsSeed}
											maxlength="80"
											placeholder="Random"
											autocomplete="off"
											disabled={Boolean(pending)}
										/>
									</label>
								</details>
							{/if}
							<button type="submit" disabled={Boolean(pending)}>
								{pending === 'settings' ? 'Saving…' : 'Save settings'}
							</button>
						</form>
					{:else}
						<dl>
							<div>
								<dt>Map</dt>
								<dd>{roomMap.name}</dd>
							</div>
							<div>
								<dt>Player limit</dt>
								<dd>{room.settings.maxPlayers}</dd>
							</div>
						</dl>
						<p class="settings-help">Only the room host can change settings.</p>
					{/if}
				</aside>
			</section>

			<footer class="room-footer">
				<span>{roomMap.rules.trainsPerPlayer} trains · {roomMap.info.tagline}</span>
				<button type="button" class="leave" disabled={Boolean(pending)} onclick={leaveRoom}>
					{pending === 'leave' ? 'Leaving…' : 'Leave room'}
				</button>
			</footer>
		{:else}
			<section class="finished-card">
				<p>Room finished</p>
				<h1>{room.finishedReason === 'abandoned' ? 'The journey was abandoned.' : 'The final whistle has blown.'}</h1>
				<span>
					{room.finishedReason === 'abandoned'
						? 'A player abandoned the active game. The room is closed and no further moves can be submitted.'
						: 'Final standings are shown on the game board.'}
				</span>
				<div class="finished-actions">
					<button type="button" disabled={Boolean(pending)} onclick={leaveRoom}>Leave finished room</button>
					<a href={lobbyHref}>Back to lobby</a>
				</div>
			</section>
		{/if}
		<dialog class="map-dialog" bind:this={mapDialog} aria-label="Choose a map">
			<div class="map-dialog-body">
				<div class="map-dialog-atlas">
					<MapAtlas
						selectedId={settingsMapId}
						onselect={id => {
							settingsMapId = id;
							const seats = getGameMap(id).players;
							if (!seats.includes(settingsMaxPlayers)) settingsMaxPlayers = Math.max(...seats);
						}}
					/>
					<form method="dialog"><button>Use {settingsMap.name}</button></form>
				</div>
				<MapDetails mapId={settingsMapId} />
			</div>
		</dialog>
	</main>
{/if}

<style>
	.seed-badge {
		padding: 0.2rem 0.5rem;
		border: 1px solid var(--border-ticket);
		border-radius: 999px;
		background: var(--surface-ticket);
		color: var(--ink-paper-muted);
		font-size: 0.6rem;
		font-weight: 800;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.room-map {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	.room-map img,
	.map-choice img {
		width: 30px;
		height: 20px;
		object-fit: cover;
		border-radius: 2px;
		box-shadow: 0 1px 3px #4f40263b;
	}
	.settings .map-choice {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		min-height: 44px;
		padding: 0.5rem 0.8rem;
		border: 1px solid #cfc7b6;
		border-radius: 0.35rem;
		background: #fffef9;
		color: #142d3e;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.map-choice span {
		margin-left: auto;
		color: #a34a3d;
		font-size: 0.75rem;
		font-weight: 800;
	}
	.map-dialog {
		width: min(78rem, calc(100% - 3rem));
		padding: clamp(1rem, 2vw, 1.75rem);
		border: 1px solid #d8d0bf;
		border-radius: 0.6rem;
		background: #fffcf5;
		box-shadow: 0 20px 60px #2b22164d;
	}
	.map-dialog::backdrop {
		background: #2b221655;
	}
	.map-dialog-body {
		display: grid;
		grid-template-columns: minmax(0, 1.5fr) minmax(300px, 1fr);
		align-items: start;
		gap: 1.5rem;
	}
	.map-dialog-atlas {
		position: sticky;
		top: 0;
	}
	.map-dialog form {
		display: flex;
		justify-content: flex-end;
		margin-top: 1rem;
	}
	.map-dialog form button {
		min-height: 44px;
		padding: 0 1.25rem;
		border: 0;
		border-radius: 0.4rem;
		background: #b6493d;
		color: white;
		font-weight: 750;
		cursor: pointer;
	}
	@media (max-width: 1000px) {
		.map-dialog-body {
			grid-template-columns: 1fr;
		}
	}
	.room-page {
		min-height: 100svh;
		padding: 1.3rem clamp(1rem, 4vw, 4rem) 2rem;
		background: radial-gradient(ellipse at 45% 35%, #fffdf5, #eee8d9);
		color: #142d3e;
	}
	.room-page > nav,
	.room-heading,
	.room-message,
	.lobby-grid,
	.room-footer {
		width: min(100%, 74rem);
		margin-inline: auto;
	}
	nav,
	.connection,
	.room-heading,
	.panel-heading,
	.room-player,
	.ready-actions,
	.room-footer,
	.finished-actions,
	.loading-actions {
		display: flex;
		align-items: center;
	}
	nav {
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 1rem;
		border-bottom: 1px solid #dcd6c7;
		padding-bottom: 1.25rem;
		margin-bottom: 2.5rem;
	}
	.lobby-link {
		margin-left: auto;
		font-size: 0.78rem;
	}
	a {
		color: inherit;
		font-weight: 700;
		text-decoration: none;
	}
	.connection {
		gap: 0.45rem;
		border: 1px solid #d9d2c4;
		border-radius: 999px;
		padding: 0.4rem 0.65rem;
		background: #fffcf5;
		color: #617079;
		font-size: 0.7rem;
		font-weight: 700;
	}
	.connection i {
		width: 0.48rem;
		height: 0.48rem;
		border-radius: 50%;
		background: #c08a39;
	}
	.connection.live i {
		background: #418764;
	}
	.connection.warning i {
		animation: pulse 1.3s ease-in-out infinite;
	}
	.room-heading {
		position: relative;
		z-index: 1;
		width: min(440px, 100%);
		margin-left: max(0px, calc((100% - 74rem) / 2 + 22px));
		margin-right: auto;
		align-items: center;
		justify-content: space-between;
		margin-bottom: -6px;
		padding: 16px 24px;
		border: 1px solid #bca77b;
		background: #f8efd7;
		box-shadow:
			inset 0 0 0 4px #fff7e5,
			1px 3px #b6a07a,
			2px 8px 13px #43311f1c;
		transform: rotate(-0.3deg);
		animation: paper-arrive 400ms ease both;
	}
	.room-heading p,
	.finished-card > p,
	.loading-card > p {
		margin: 0 0 0.6rem;
		color: #a34a3d;
		font-size: 0.7rem;
		font-weight: 800;
		letter-spacing: 0.13em;
		text-transform: uppercase;
	}
	.room-heading h1 {
		margin: 0;
		font-family: Georgia, serif;
		font-size: clamp(2.3rem, 4vw, 3.4rem);
		font-weight: 400;
		letter-spacing: 0.06em;
		line-height: 1;
	}
	.room-heading > div > span,
	.finished-card > span,
	.loading-card > span {
		display: block;
		margin-top: 0.75rem;
		color: #647077;
		line-height: 1.6;
	}
	.occupancy {
		text-align: center;
		border-left: 1px dashed #bfa779;
		padding: 20px 0 20px 24px;
	}
	.occupancy strong,
	.occupancy span {
		display: block;
	}
	.occupancy strong {
		font-family: Georgia, serif;
		font-size: 2rem;
	}
	.occupancy span {
		color: #647077;
		font-size: 0.68rem;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}
	.room-message,
	.game-message {
		border: 1px solid #bfcebf;
		border-radius: 0.5rem;
		padding: 0.7rem 0.9rem;
		background: #edf3e9;
		color: #3e654d;
		font-size: 0.75rem;
	}
	.room-message {
		margin-bottom: 1rem;
	}
	.room-message.error,
	.game-message.error {
		border-color: #d9b2a7;
		background: #fff1e9;
		color: #a13f31;
	}
	.lobby-grid {
		display: grid;
		grid-template-columns: minmax(0, 1.35fr) minmax(16rem, 0.65fr);
		align-items: start;
		gap: 12px;
	}
	.panel {
		border: 1px solid #b49b72;
		border-radius: 4px 8px 3px 6px;
		padding: clamp(1rem, 3vw, 1.6rem);
		background: #f6edda;
		box-shadow:
			inset 0 0 0 3px #fff7e7,
			0 3px #b8a17b,
			4px 12px 18px #47372526;
		animation: paper-arrive 440ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
	}
	.panel-heading {
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1.2rem;
	}
	.panel-heading h2 {
		margin: 0;
		font-family: Georgia, serif;
		font-size: 1.5rem;
		font-weight: 400;
	}
	.panel-heading > span {
		border-radius: 999px;
		padding: 0.35rem 0.65rem;
		background: #ede8dc;
		color: #637176;
		font-size: 0.65rem;
		font-weight: 700;
	}
	.player-list {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.7rem;
	}
	.room-player,
	.empty-seat {
		min-height: 4.2rem;
		border: 1px solid #e1dacb;
		border-radius: 0.5rem;
		padding: 0.75rem;
		background: #f8f5ed;
	}
	.room-player {
		gap: 0.7rem;
		padding: 7px 13px 7px 7px;
		border: 1px solid #9f8253;
		border-radius: 7px 3px 7px 4px;
		background: color-mix(in srgb, var(--traveler-color) 74%, #302922);
		color: #fff0d1;
		box-shadow:
			inset 0 0 0 2px #e1c99a,
			1px 3px #a68f69,
			2px 6px 9px #36291d22;
		transition: filter 200ms;
	}
	.player-portrait {
		width: 58px;
		height: 76px;
		object-fit: cover;
		border: 1px solid #ceb584;
		border-radius: 3px;
	}
	.room-player strong {
		font:
			700 22px/1.2 Georgia,
			serif;
	}
	.roster {
		transform: rotate(-0.45deg);
	}
	.settings {
		transform: rotate(0.6deg);
		margin-top: 14px;
	}
	.copy-code {
		margin-top: 10px;
		border: 0;
		border-bottom: 1px solid #a88d63;
		padding: 2px 0;
		background: none;
		color: #625e4f;
		font-size: 12px;
	}
	.advanced-settings {
		font-size: 12px;
		color: #726b5b;
	}
	.advanced-settings summary {
		cursor: pointer;
	}
	.advanced-settings label {
		margin-top: 12px;
	}
	@keyframes paper-arrive {
		from {
			opacity: 0;
			translate: 0 22px;
		}
		to {
			opacity: 1;
			translate: 0 0;
		}
	}
	.room-player.inactive {
		opacity: 0.55;
	}
	.room-player > div {
		min-width: 0;
		flex: 1;
	}
	.room-player strong,
	.room-player > div span {
		display: block;
		overflow-wrap: anywhere;
	}
	.room-player > div span {
		margin-top: 0.2rem;
		color: #efe0bb;
		font-size: 0.67rem;
	}
	.ready-badge {
		border-radius: 999px;
		padding: 0.3rem 0.5rem;
		font-size: 0.6rem;
		font-weight: 800;
		text-transform: uppercase;
	}
	.ready-badge {
		background: #f5e8c51c;
		color: #f4e6c4;
		border: 1px solid #e4cea55c;
	}
	.ready-badge.ready {
		background: #f1e7c5;
		color: #3b6444;
		transform: rotate(-4deg);
	}
	.remove-player {
		flex: none;
		width: 1.4rem;
		height: 1.4rem;
		border: 1px solid #e4cea55c;
		border-radius: 999px;
		background: transparent;
		color: #f4e6c4;
		font-size: 0.9rem;
		line-height: 1;
		cursor: pointer;
	}
	.remove-player:hover:not(:disabled) {
		background: #f5e8c52e;
	}
	.ready-badge.inactive-badge {
		color: #976453;
	}
	.empty-seat {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		border-style: dashed;
		color: #7b827f;
		font-size: 0.75rem;
		background: transparent;
	}
	.empty-seat span {
		display: grid;
		width: 2.3rem;
		height: 2.3rem;
		place-items: center;
		border: 1px dashed #c0b9aa;
		border-radius: 50%;
	}
	.ready-actions {
		gap: 0.6rem;
		margin-top: 1.2rem;
	}
	button,
	select,
	input {
		font: inherit;
	}
	button {
		cursor: pointer;
		transition:
			transform 180ms ease,
			box-shadow 180ms ease;
	}
	button:not(:disabled):hover {
		transform: translateY(-1px);
		box-shadow: 0 4px 10px #75613f18;
	}
	button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
	.ready-actions button,
	.settings button,
	.loading-actions button,
	.finished-actions button {
		min-height: 44px;
		border: 1px solid #cfc7b6;
		border-radius: 0.4rem;
		padding: 0.75rem 1rem;
		background: #f0eadd;
		color: #233d4b;
		font-weight: 750;
	}
	.ready-actions button.ready {
		border-color: #b4c9ae;
		background: #dfebd9;
		color: #3d6542;
	}
	.ready-actions button.start {
		margin-left: auto;
		border-color: #b6493d;
		background: #b6493d;
		color: white;
	}
	.start-help,
	.settings-help {
		margin: 0.75rem 0 0;
		color: #647077;
		font-size: 0.7rem;
	}
	.settings form,
	.settings label {
		display: grid;
	}
	.settings form {
		gap: 1.2rem;
	}
	.settings label {
		gap: 0.5rem;
	}
	.settings label > span,
	.settings dt {
		color: #647077;
		font-size: 0.65rem;
		font-weight: 800;
		letter-spacing: 0.07em;
		text-transform: uppercase;
	}
	.settings input,
	.settings select {
		width: 100%;
		min-height: 44px;
		border: 1px solid #cfc7b6;
		border-radius: 0.35rem;
		padding: 0.75rem;
		background: #fffef9;
		color: #142d3e;
	}
	input:focus,
	select:focus {
		outline: 2px solid #698ba3;
		outline-offset: 2px;
	}
	.settings dl {
		display: grid;
		gap: 0;
		margin: 0;
	}
	.settings dl div {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		border-bottom: 1px solid #e1dacb;
		padding: 0.8rem 0;
	}
	.settings dd {
		margin: 0;
		font-size: 0.78rem;
		text-align: right;
		word-break: break-word;
	}
	.room-footer {
		justify-content: space-between;
		gap: 1rem;
		margin-top: 1.25rem;
		border-top: 1px solid #dcd6c7;
		padding-top: 1rem;
		color: #647077;
		font-size: 0.7rem;
	}
	.leave,
	.danger-link,
	.small-button {
		min-height: 36px;
		border: 1px solid #cfc7b6;
		border-radius: 0.35rem;
		padding: 0.5rem 0.7rem;
		background: #fffcf5;
		color: #455e6a;
	}
	.leave,
	.danger-link {
		border-color: #dab8ae;
		color: #a24739;
	}
	.loading-card,
	.finished-card {
		width: min(100%, 48rem);
		margin: 8vh auto 0;
		border: 1px solid #d8d0bf;
		border-radius: 0.6rem;
		padding: clamp(2rem, 6vw, 4rem);
		background: #fffcf5;
		box-shadow: 0 12px 35px #75613f12;
		text-align: center;
	}
	.loading-card h1,
	.finished-card h1 {
		margin: 0;
		font-family: Georgia, serif;
		font-size: clamp(2rem, 6vw, 4rem);
		font-weight: 400;
	}
	.signal {
		width: 0.8rem;
		height: 0.8rem;
		margin: 0 auto 1rem;
		border-radius: 50%;
		background: #c08a39;
		animation: pulse 1.3s ease-in-out infinite;
	}
	.signal.warning {
		background: #b6493d;
	}
	.loading-actions,
	.finished-actions {
		justify-content: center;
		flex-wrap: wrap;
		gap: 1rem;
		margin-top: 1.5rem;
	}
	.live-room {
		min-height: 100svh;
		background: radial-gradient(ellipse at 45% 35%, #fffdf5, #eee8d9);
	}
	.game-room-menu {
		position: fixed;
		top: 0.75rem;
		left: 50%;
		z-index: 30;
		transform: translateX(-50%);
	}
	.game-room-menu summary {
		display: flex;
		width: 2.25rem;
		height: 2.25rem;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		border: 1px solid #d6cebd;
		border-radius: 50%;
		background: #fffcf5;
		box-shadow: 0 3px 10px #75613f1a;
		color: #142d3e;
		font-size: 0.58rem;
		letter-spacing: 0.08em;
		cursor: pointer;
		list-style: none;
	}
	.game-room-menu summary::-webkit-details-marker {
		display: none;
	}
	.game-room-menu summary > i {
		position: absolute;
		top: 0.1rem;
		right: 0.1rem;
		width: 0.5rem;
		height: 0.5rem;
		border: 1px solid #fffcf5;
		border-radius: 50%;
		background: #c08a39;
	}
	.game-room-menu summary > i.live {
		background: #418764;
	}
	.game-room-menu summary > i.warning {
		animation: pulse 1.3s ease-in-out infinite;
	}
	.game-room-popover {
		position: absolute;
		top: calc(100% + 0.5rem);
		left: 50%;
		display: grid;
		width: 16.5rem;
		gap: 0.75rem;
		border: 1px solid #d6cebd;
		border-radius: 0.6rem;
		padding: 0.9rem;
		transform: translateX(-50%);
		background: #fffcf5;
		box-shadow: 0 10px 25px #75613f26;
		color: #142d3e;
		font-size: 0.68rem;
	}
	.room-title {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.room-title span {
		color: #647077;
		text-transform: uppercase;
	}
	.room-title strong {
		letter-spacing: 0.08em;
	}
	.game-room-actions {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		border-top: 1px solid #e1dacb;
		padding-top: 0.75rem;
	}
	.game-room-actions a {
		margin-right: auto;
	}
	.game-message {
		position: fixed;
		z-index: 12;
		top: 4rem;
		left: 50%;
		max-width: min(90vw, 32rem);
		transform: translateX(-50%);
		box-shadow: 0 5px 15px #75613f1a;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.4;
		}
	}
	@media (max-width: 800px) {
		.room-page {
			padding-inline: 1rem;
		}
		.lobby-grid {
			grid-template-columns: 1fr;
		}
		.room-heading {
			margin-left: 10px;
		}
		.room-player {
			min-height: 94px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.panel,
		.room-heading {
			animation: none;
		}
		button {
			transition: none;
		}
		.connection.warning i,
		.game-room-menu summary > i.warning,
		.signal {
			animation: none;
		}
	}
</style>
