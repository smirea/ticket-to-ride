<script lang="ts">
	import {
		TRAIN_COLORS,
		cityName,
		getGameMap,
		viewCanBuildStation,
		viewNextStationCost,
		viewStationOwners,
		type TrainColor,
	} from '@repo/game';
	import CardPayment from '$lib/game/CardPayment.svelte';
	import { playerColor } from '$lib/design/tokens';
	import type { ActionProps } from '..';
	import StationIcon from './StationIcon.svelte';
	let { view, send, disabled, pickCity }: ActionProps = $props();
	type Payment = { paymentColor: TrainColor; locomotives: number; cars: number };
	const player = $derived(view.players.find(item => item.id === view.viewerId));
	const hand = $derived(view.self?.hand);
	const cost = $derived(player ? viewNextStationCost(view, player.id) : undefined);
	const freeCities = $derived(
		getGameMap(view.mapId)
			.cities.map(city => city.id)
			.filter(id => !viewStationOwners(view)[id]),
	);
	let cityId = $state<string>();
	let picking = $state(false);
	// One payment per color held, topped up with locomotives, and one of locomotives alone; the engine keeps the legal ones.
	const payments = $derived.by((): Payment[] => {
		const city = cityId ?? freeCities[0];
		if (!hand || cost === undefined || !city) return [];
		const options = TRAIN_COLORS.filter(color => hand[color] > 0).map(color => ({
			paymentColor: color,
			locomotives: Math.max(0, cost - hand[color]),
			cars: Math.min(cost, hand[color]),
		}));
		options.push({ paymentColor: 'red', locomotives: cost, cars: 0 });
		return options
			.filter(option => viewCanBuildStation(view, city, option.paymentColor, option.locomotives) === null)
			.sort((a, b) => a.locomotives - b.locomotives);
	});

	async function start() {
		picking = true;
		const picked = await pickCity(freeCities, `Choose a city for your station`);
		picking = false;
		if (!picked) return;
		if (payments.length === 1) return build(picked, payments[0]!);
		cityId = picked;
	}
	async function build(city: string, payment: Payment) {
		cityId = undefined;
		if (viewCanBuildStation(view, city, payment.paymentColor, payment.locomotives) !== null) return;
		await send({
			type: 'build-station',
			cityId: city,
			paymentColor: payment.paymentColor,
			locomotives: payment.locomotives,
		});
	}
	$effect(() => {
		if (disabled) cityId = undefined;
	});
</script>

{#if cost !== undefined && player}
	{#if cityId}
		<div class="station-payment" role="group" aria-label={`Pay for a station in ${cityName(view, cityId)}`}>
			<p><StationIcon color={playerColor(player.color)} size={16} /> {cityName(view, cityId)}</p>
			<div class="options">
				{#each payments as payment (`${payment.paymentColor}-${payment.locomotives}`)}
					<button
						onclick={() => build(cityId!, payment)}
						aria-label={`Pay ${payment.cars ? `${payment.cars} ${payment.paymentColor}` : ''}${payment.cars && payment.locomotives ? ' and ' : ''}${payment.locomotives ? `${payment.locomotives} locomotive` : ''}`}
					>
						<CardPayment color={payment.paymentColor} cars={payment.cars} locomotives={payment.locomotives} />
					</button>
				{/each}
			</div>
			<button class="cancel" onclick={() => (cityId = undefined)}>Cancel</button>
		</div>
	{:else}
		<button
			class="build-station"
			disabled={disabled || picking || payments.length === 0 || freeCities.length === 0}
			onclick={start}
			aria-label={`Build a station for ${cost} ${cost === 1 ? 'card' : 'cards'}`}
		>
			<StationIcon color={playerColor(player.color)} size={22} /><span>Station</span><small>{cost}</small>
		</button>
	{/if}
{/if}

<style>
	.build-station,
	.station-payment {
		align-self: start;
		margin: 12px 0 0 25px;
		border: 1px solid #c6b994;
		border-radius: 3px;
		background: #f8f0da;
		box-shadow:
			0 2px 0 #ccb991,
			2px 7px 9px #54422626;
	}
	.build-station {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 9px 18px;
		transform: rotate(1.5deg);
		transition: transform 170ms ease;
	}
	.build-station:hover:not(:disabled) {
		transform: rotate(0) translateY(-3px);
	}
	.build-station:disabled {
		opacity: 0.5;
	}
	.build-station span {
		font-size: 12px;
		font-weight: 600;
	}
	.build-station small {
		min-width: 18px;
		padding: 1px 5px;
		border-radius: 9px;
		background: #3a2f22;
		color: #fff4dc;
		font-size: 11px;
		font-weight: 700;
	}
	.station-payment {
		display: grid;
		gap: 8px;
		padding: 10px 12px;
		font-family: Georgia, serif;
	}
	.station-payment p {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-weight: 700;
	}
	.options {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.options button {
		display: flex;
		padding: 4px;
		border: 1px solid transparent;
		border-radius: 5px;
		background: none;
	}
	.options button:hover,
	.options button:focus-visible {
		border-color: #c2603e;
		background: #fff8e8;
	}
	.cancel {
		justify-self: start;
		padding: 0;
		border: 0;
		background: none;
		color: #6b5a44;
		font-size: 12px;
		text-decoration: underline;
	}
</style>
