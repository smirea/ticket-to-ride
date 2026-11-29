<script lang="ts">
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import GameScreen from '$lib/game/GameScreen.svelte';
	import GameText from '$lib/game/GameText.svelte';
	import { loadSoloSave, storeSoloSave } from '$lib/session/solo-save';
	import {
		chooseBotCommand,
		commandFor,
		createGameSession,
		projectCuesForViewer,
		viewFor,
		type AnimationCue,
		type ClientCommand,
		type Command,
		type GameSession,
	} from '@repo/game';
	import { onDestroy, untrack } from 'svelte';

	type PageData = { name: string; mapId: string; bots: number; startFresh: boolean };
	let { data }: { data: PageData } = $props();

	const VIEWER = 'player';
	const BOT_DELAY_MS = [900, 450, 160];
	let error = $state('');
	let session: GameSession = untrack(() => startSession());
	let view = $state.raw(viewFor(session.state, VIEWER));
	let cues = $state.raw<readonly AnimationCue[]>([]);
	let cueVersion = $state(0);
	// A new game is a new table: GameScreen remounts and its pending animations are cancelled.
	let table = $state(0);
	let botSpeed = $state(1);
	let gameIdle = false;
	let botTimer: ReturnType<typeof setTimeout> | undefined;

	function startSession(): GameSession {
		if (!data.startFresh) {
			const saved = loadSoloSave();
			if (saved && 'save' in saved) return createGameSession({ save: saved.save });
			if (saved) error = 'Your saved game could not be loaded. A new journey is ready.';
		}
		return newSession(data.mapId, data.bots);
	}

	function newSession(mapId: string, botCount: number): GameSession {
		return createGameSession({ seed: `solo-${crypto.randomUUID()}`, mapId, humanName: data.name, botCount });
	}

	function show(next: readonly AnimationCue[]) {
		view = viewFor(session.state, VIEWER);
		cues = projectCuesForViewer(next, VIEWER);
		cueVersion += 1;
		if (!storeSoloSave(session))
			error = 'This browser could not save your journey. Keep this tab open to continue playing.';
	}

	function dispatch(cmd: Command): boolean {
		const result = session.dispatch(cmd);
		if (!result.ok) {
			error = result.error;
			return false;
		}
		error = '';
		show(result.cues);
		scheduleBot();
		return true;
	}

	function send(cmd: ClientCommand) {
		return dispatch(commandFor(VIEWER, cmd));
	}

	afterNavigate(async ({ complete }) => {
		await complete;
		if (data.startFresh && page.url.searchParams.has('new')) {
			const url = new URL(window.location.href);
			url.searchParams.delete('new');
			replaceState(url, page.state);
		}
	});

	onDestroy(() => clearTimeout(botTimer));
	storeSoloSave(session);

	function restart() {
		clearTimeout(botTimer);
		error = '';
		// Restart keeps the table of the game on screen, which may be a resumed save rather than the URL's choice.
		session = newSession(session.state.mapId, session.state.players.length - 1);
		table += 1;
		show([]);
		scheduleBot();
	}

	function setIdle(idle: boolean) {
		gameIdle = idle;
		scheduleBot();
	}

	// Rivals move one at a time, once the table has finished animating the previous move.
	function scheduleBot() {
		clearTimeout(botTimer);
		if (!gameIdle || !chooseBotCommand(session.state)) return;
		botTimer = setTimeout(() => {
			const cmd = chooseBotCommand(session.state);
			if (cmd) dispatch(cmd);
		}, BOT_DELAY_MS[botSpeed]);
	}
</script>

<svelte:head>
	<title>Single Player — Ticket to Travel</title>
</svelte:head>

<div class="game-page">
	{#key table}<GameScreen
			{view}
			{cues}
			{cueVersion}
			{send}
			onrestart={restart}
			ongamespeedchange={speed => (botSpeed = speed)}
			onidlechange={setIdle}
		/>{/key}
	{#if error}<p class="game-message error" role="alert"><GameText text={error} /></p>{/if}
</div>

<style>
	.game-page {
		min-height: 100svh;
		background: var(--surface-table);
	}

	.game-message {
		position: fixed;
		top: 0.6rem;
		left: 50%;
		z-index: var(--z-toast);
		margin: 0;
		transform: translateX(-50%);
		border: 1px solid rgb(247 231 193 / 0.28);
		border-radius: 999px;
		padding: 0.35rem 0.7rem;
		background: var(--surface-toast);
		box-shadow: 0 0.65rem 1.6rem rgb(0 0 0 / 0.24);
		backdrop-filter: blur(12px);
		color: var(--ink-toast);
		font-size: 0.62rem;
		font-weight: 700;
		pointer-events: none;
	}

	.game-message.error {
		border-color: rgb(255 148 128 / 0.45);
		color: var(--signal-danger-soft);
	}
</style>
