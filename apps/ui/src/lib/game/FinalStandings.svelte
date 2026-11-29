<script lang="ts">
	import { getGameMap, type PlayerView, type ScoreLine } from '@repo/game';
	import { playerPortraitAssets } from './assets';
	import PointsSeal from './PointsSeal.svelte';

	let { view }: { view: PlayerView } = $props();
	const map = $derived(getGameMap(view.mapId));
	const results = $derived(view.finalResults ?? []);

	// Lines that share a group (e.g. each railroad's shares) read as one total, with the lines as its detail.
	function scoreGroups(lines: readonly ScoreLine[]) {
		const groups = new Map<string, { label: string; points: number; detail: string[] }>();
		for (const line of lines) {
			const key = line.group ?? line.id;
			const group = groups.get(key) ?? { label: line.group ?? line.label, points: 0, detail: [] };
			group.points += line.points;
			group.detail.push(`${line.label} ${signed(line.points)}`);
			groups.set(key, group);
		}
		return [...groups.values()].map(group => ({
			...group,
			detail: group.detail.length > 1 ? group.detail.join(', ') : undefined,
		}));
	}
	const signed = (points: number) => `${points >= 0 ? '+' : ''}${points}`;
</script>

<ol class="standings">
	{#each results as result (result.playerId)}
		{@const player = view.players.find(item => item.id === result.playerId)}
		<li class:winner={result.rank === 1}>
			<span class="rank" aria-label={`Rank ${result.rank}`}>{result.rank}</span>
			{#if player}<img src={playerPortraitAssets[player.color]} alt="" />{/if}
			<div class="who">
				<strong>{player?.id === view.viewerId ? 'You' : player?.name}</strong>
				<small
					>{result.completedTickets}
					{result.completedTickets === 1 ? 'ticket' : 'tickets'} connected{#if map.rules.longestPathBonus}
						· longest trail {result.longestPath}{/if}</small
				>
			</div>
			<strong class="final-score"
				><span class="final-seal"><PointsSeal /></span><span aria-label={`${result.finalScore} points`}
					>{result.finalScore}</span
				></strong
			>
			<p class="lines">
				<span>Routes {result.routePoints}</span>
				<span>Tickets {signed(result.ticketPoints)}</span>
				{#if map.rules.longestPathBonus}<span>Longest trail {signed(result.longestRouteBonus)}</span>{/if}
				{#each scoreGroups(result.bonuses) as bonus (bonus.label)}
					<span class="bonus"
						>{bonus.label}
						{signed(bonus.points)}{#if bonus.detail}<small class="detail">{bonus.detail}</small>{/if}</span
					>
				{/each}
			</p>
		</li>
	{/each}
</ol>

<style>
	.standings {
		display: grid;
		gap: 12px;
		margin: 24px 0 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 9px;
		flex-wrap: wrap;
		padding: 12px;
		border-bottom: 1px solid var(--border-paper);
	}
	.winner {
		background: var(--surface-ticket-shade);
		border-radius: 6px;
	}
	img {
		width: 34px;
		height: 34px;
		border-radius: 50%;
		object-fit: cover;
	}
	.rank {
		color: var(--brass-deep);
		font-size: 18px;
	}
	.who {
		flex: 1;
	}
	.who small {
		display: block;
		margin-top: 4px;
		font-size: 9px;
		color: var(--ink-faint);
	}
	.final-score {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 26px;
	}
	.final-seal {
		width: 25px;
		height: 25px;
		flex-shrink: 0;
	}
	.lines {
		flex-basis: 100%;
		display: flex;
		flex-wrap: wrap;
		gap: 2px 10px;
		justify-content: space-between;
		margin: 0;
		font-size: 10px;
		color: var(--ink-paper-muted);
	}
	.bonus {
		position: relative;
	}
	/* A grouped line (Pennsylvania's shares) shows what it adds up on hover or focus of the standings row. */
	.detail {
		position: absolute;
		bottom: calc(100% + 4px);
		right: 0;
		z-index: var(--z-raised);
		width: max-content;
		max-width: 240px;
		padding: 5px 7px;
		border: 1px solid var(--border-paper-strong);
		border-radius: 3px;
		background: var(--surface-ticket);
		box-shadow: var(--shadow-paper);
		color: var(--ink-paper);
		font-size: 10px;
		opacity: 0;
		pointer-events: none;
		transition: opacity var(--duration-fast);
	}
	.bonus:hover .detail,
	li:focus-within .detail {
		opacity: 1;
	}
</style>
