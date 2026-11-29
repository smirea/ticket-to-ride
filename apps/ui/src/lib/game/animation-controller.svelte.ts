import {
	getGameMap,
	TRAIN_CARDS,
	type AnimationCue,
	type DestinationTicket,
	type PlayerColor,
	type PlayerView,
	type Route,
	type RouteId,
	type TicketId,
	type TrainCard,
	type TrainHand,
} from '@repo/game';
import { tick } from 'svelte';
import type { CarriageSprite } from './board/carriage-sprites';
import { paperPose, type PaperPose } from './paper-pose';

export type Flight = {
	id: number;
	color?: TrainCard;
	ticket?: DestinationTicket;
	from: PaperPose;
	to: PaperPose;
	// Turns face up on the way, like a card drawn blind from the deck.
	blind?: boolean;
	// Stays face down, like a card another player draws blind.
	faceDown?: boolean;
	delay?: number;
};
export type MarketCard = { id: number; color: TrainCard };
export type ClaimFlightState = {
	cards: { color: TrainCard; from: PaperPose }[];
	loadSprites: () => Promise<CarriageSprite[]>;
	settled: boolean;
};

type Environment = {
	reduceMotion: () => boolean;
	claimSprites: (route: Route, color: PlayerColor) => Promise<CarriageSprite[]>;
};

type Batch = { cues: readonly AnimationCue[]; view: PlayerView };

// How long another player's carriages take to arrive one by one before the board draws them at rest.
const ARRIVAL_MS = 1600;

/**
 * Plays the table's choreography from the engine's `AnimationCue` stream: card flights from the market and deck,
 * market restocks and three-locomotive redeals, the viewer's carriages flying from the hand to a claimed route,
 * other players' carriages arriving, and ticket completions waiting for their celebration.
 *
 * The new view renders as soon as it arrives. `consume` runs before that render and masks what is still in
 * flight (cards not yet in the hand, cards not yet spent, carriages not yet landed), so nothing pops in early.
 * Batches play in order. `reset` and `destroy` cancel every pending step through a token, so a stale animation
 * never resolves into a newer table.
 */
export class AnimationController {
	flights = $state<Flight[]>([]);
	market = $state<MarketCard[]>([]);
	departingMarketId = $state<number>();
	incomingCard = $state<TrainCard>();
	handReflowing = $state(false);
	landingRouteIds = $state<RouteId[]>([]);
	arrivingRouteIds = $state<RouteId[]>([]);
	claimFlight = $state<ClaimFlightState>();
	// Tickets the viewer just completed, oldest first, waiting for their celebration.
	completions = $state<TicketId[]>([]);
	#handDelta = $state<Partial<Record<TrainCard, number>>>({});
	#pending = $state(0);

	#token = 0;
	#chain: Promise<void> = Promise.resolve();
	#serial = 0;
	#landings = new Map<number, () => void>();
	#finishClaim: (() => void) | undefined;
	#masked = new WeakSet<AnimationCue>();
	#latest: PlayerView | undefined;

	constructor(private readonly env: Environment) {}

	/** True while a batch of cues is still playing. */
	get playing(): boolean {
		return this.#pending > 0;
	}

	/** The hand as the table shows it: the view's hand with in-flight cards held back or still showing. */
	displayHand(hand: TrainHand | undefined): TrainHand | undefined {
		if (!hand) return undefined;
		const shown = { ...hand };
		for (const card of TRAIN_CARDS) shown[card] = Math.max(0, shown[card] + (this.#handDelta[card] ?? 0));
		return shown;
	}

	/** Starts over at `view`: every pending step is cancelled and the market is dealt as it stands. */
	reset(view: PlayerView): void {
		this.#cancel();
		this.#latest = view;
		this.market = view.faceUpTrainCards.map(color => ({ id: ++this.#serial, color }));
	}

	destroy(): void {
		this.#cancel();
	}

	/** Takes the cues of the change that produced `view`. Call it before `view` renders. */
	consume(cues: readonly AnimationCue[], view: PlayerView): void {
		this.#latest = view;
		const masking = !this.env.reduceMotion();
		const delta = { ...this.#handDelta };
		for (const cue of cues) {
			if (cue.cue === 'card-drawn' && cue.playerId === view.viewerId && masking) {
				const card = cue.source === 'face-up' ? cue.card : cue.private?.card;
				if (card) {
					delta[card] = (delta[card] ?? 0) - 1;
					this.#masked.add(cue);
				}
			} else if (cue.cue === 'route-claimed' && cue.playerId === view.viewerId) {
				if (masking) {
					delta[cue.paymentColor] = (delta[cue.paymentColor] ?? 0) + cue.cars;
					delta.locomotive = (delta.locomotive ?? 0) + cue.locomotives;
					this.landingRouteIds = [...this.landingRouteIds, cue.routeId];
					this.#masked.add(cue);
				}
			} else if (cue.cue === 'route-claimed') {
				this.#arrive(cue.routeId);
			} else if (cue.cue === 'ticket-completed' && cue.playerId === view.viewerId) {
				this.completions = [...this.completions, cue.ticketId];
			}
		}
		this.#handDelta = delta;
		this.#enqueue({ cues, view });
	}

	/** Follows a view that arrived without cues, e.g. after reconnecting: the market settles to it once idle. */
	follow(view: PlayerView): void {
		this.#latest = view;
		if (!this.playing) this.#enqueue({ cues: [], view });
	}

	/** The next celebration, removed from the queue. */
	takeCompletion(): TicketId | undefined {
		const [next, ...rest] = this.completions;
		this.completions = rest;
		return next;
	}

	/** Flies a card or ticket; `landed` resolves when it arrives or the table resets. Remove it with `drop`. */
	launch(flight: Omit<Flight, 'id'>): { id: number; landed: Promise<void> } {
		const id = ++this.#serial;
		if (this.env.reduceMotion()) return { id, landed: Promise.resolve() };
		this.flights = [...this.flights, { ...flight, id }];
		return { id, landed: new Promise<void>(resolve => this.#landings.set(id, resolve)) };
	}

	land(id: number): void {
		this.#landings.get(id)?.();
		this.#landings.delete(id);
	}

	drop(...ids: number[]): void {
		this.flights = ids.length ? this.flights.filter(flight => !ids.includes(flight.id)) : [];
	}

	finishClaimFlight(): void {
		this.#finishClaim?.();
	}

	#cancel(): void {
		this.#token += 1;
		for (const resolve of this.#landings.values()) resolve();
		this.#landings.clear();
		this.#finishClaim?.();
		this.#finishClaim = undefined;
		this.#chain = Promise.resolve();
		this.#pending = 0;
		this.flights = [];
		this.claimFlight = undefined;
		this.departingMarketId = undefined;
		this.incomingCard = undefined;
		this.handReflowing = false;
		this.#handDelta = {};
		this.landingRouteIds = [];
		this.arrivingRouteIds = [];
		this.completions = [];
	}

	#enqueue(batch: Batch): void {
		const token = this.#token;
		this.#pending += 1;
		this.#chain = this.#chain
			.then(() => this.#play(batch, token))
			.catch(error => console.error('A table animation failed.', error))
			.finally(() => {
				if (token !== this.#token) return;
				this.#pending -= 1;
				const latest = this.#latest;
				if (this.#pending === 0 && latest && !sameCards(this.market, latest.faceUpTrainCards)) {
					this.#enqueue({ cues: [], view: latest });
				}
			});
	}

	#pause(ms: number, token: number): Promise<boolean> {
		const wait = this.env.reduceMotion() ? 0 : ms;
		return new Promise(resolve => setTimeout(() => resolve(token === this.#token), wait));
	}

	async #play({ cues, view }: Batch, token: number): Promise<void> {
		const alive = () => token === this.#token;
		let reset: TrainCard[] | undefined;
		let target: TrainCard[] | undefined;
		for (const cue of cues) {
			if (!alive()) return;
			if (cue.cue === 'card-drawn') await this.#draw(cue, view, token);
			else if (cue.cue === 'route-claimed' && cue.playerId === view.viewerId) await this.#claim(cue, view, token);
			else if (cue.cue === 'market-reset') reset ??= cue.discarded;
			else if (cue.cue === 'market-changed') target = cue.cards;
		}
		if (!alive()) return;
		const settled = target ?? (cues.length ? undefined : view.faceUpTrainCards);
		if (settled && !sameCards(this.market, settled)) await this.#settleMarket(settled, reset, token);
	}

	async #draw(cue: Extract<AnimationCue, { cue: 'card-drawn' }>, view: PlayerView, token: number): Promise<void> {
		const card = cue.source === 'face-up' ? cue.card : cue.private?.card;
		const slot = cue.source === 'face-up' ? this.market[cue.index] : undefined;
		const origin = slot
			? document.querySelector<HTMLElement>(`[data-market-card="${slot.id}"]`)
			: document.querySelector<HTMLElement>('[data-train-deck]');
		this.departingMarketId = slot?.id;
		try {
			if (cue.playerId === view.viewerId) {
				if (!card || !this.#masked.has(cue)) return;
				this.incomingCard = card;
				this.handReflowing = true;
				await tick();
				if (!(await this.#pause(280, token))) return;
				this.handReflowing = false;
				const target = document.querySelector<HTMLElement>(`[data-hand-color="${card}"]`);
				let flight: number | undefined;
				if (origin && target) {
					const count = (this.displayHand(view.self?.hand)?.[card] ?? 0) + 1;
					const launched = this.launch({
						color: card,
						from: paperPose(origin),
						to: { ...paperPose(target), count },
						blind: cue.source === 'deck',
					});
					flight = launched.id;
					await launched.landed;
				}
				if (token !== this.#token) return;
				this.#handDelta = { ...this.#handDelta, [card]: (this.#handDelta[card] ?? 0) + 1 };
				this.incomingCard = undefined;
				await tick();
				if (flight !== undefined) this.drop(flight);
				return;
			}
			const plaque = document.querySelector<HTMLElement>(`[data-player-plaque="${cue.playerId}"] .portrait`);
			if (!origin || !plaque || this.env.reduceMotion()) return;
			const from = paperPose(origin);
			const seat = paperPose(plaque);
			const width = seat.width * 0.7;
			const launched = this.launch({
				...(card ? { color: card } : {}),
				faceDown: !card,
				from,
				to: {
					x: seat.x + (seat.width - width) / 2,
					y: seat.y + seat.height * 0.2,
					width,
					height: width / 0.7,
					angle: 8,
				},
			});
			await launched.landed;
			this.drop(launched.id);
		} finally {
			if (token === this.#token && slot) {
				this.market = this.market.filter(item => item.id !== slot.id);
				this.departingMarketId = undefined;
				await this.#pause(260, token);
			}
		}
	}

	async #claim(cue: Extract<AnimationCue, { cue: 'route-claimed' }>, view: PlayerView, token: number) {
		if (!this.#masked.has(cue)) return;
		const route = getGameMap(view.mapId).route(cue.routeId);
		const player = view.players.find(item => item.id === cue.playerId);
		const colors: TrainCard[] = [
			...Array<TrainCard>(cue.cars).fill(cue.paymentColor),
			...Array<TrainCard>(cue.locomotives).fill('locomotive'),
		];
		const cards = colors.flatMap(color => {
			const element = document.querySelector<HTMLElement>(`[data-hand-color="${color}"]`);
			return element ? [{ color, from: paperPose(element.querySelector<HTMLElement>('.card-face') ?? element) }] : [];
		});
		const delta = { ...this.#handDelta };
		delta[cue.paymentColor] = (delta[cue.paymentColor] ?? 0) - cue.cars;
		delta.locomotive = (delta.locomotive ?? 0) - cue.locomotives;
		this.#handDelta = delta;
		const land = () => (this.landingRouteIds = this.landingRouteIds.filter(id => id !== cue.routeId));
		if (!route || !player || !cards.length) {
			land();
			return;
		}
		this.claimFlight = {
			cards,
			loadSprites: () => this.env.claimSprites(route, player.color),
			settled: false,
		};
		await new Promise<void>(resolve => (this.#finishClaim = resolve));
		this.#finishClaim = undefined;
		if (token !== this.#token) return;
		land();
		await tick();
		if (this.claimFlight) this.claimFlight = { ...this.claimFlight, settled: true };
		if (!(await this.#pause(240, token))) return;
		this.claimFlight = undefined;
	}

	#arrive(routeId: RouteId): void {
		const token = this.#token;
		this.arrivingRouteIds = [...this.arrivingRouteIds, routeId];
		setTimeout(() => {
			if (token === this.#token) this.arrivingRouteIds = this.arrivingRouteIds.filter(id => id !== routeId);
		}, ARRIVAL_MS);
	}

	/** Deals the market up to `target`; `reset` is the market three locomotives sent to the discards first. */
	async #settleMarket(target: readonly TrainCard[], reset: readonly TrainCard[] | undefined, token: number) {
		const deal = async (cards: readonly TrainCard[]) => {
			for (let index = this.market.length; index < cards.length; index += 1) {
				this.market = [...this.market, { id: ++this.#serial, color: cards[index]! }];
				if (!(await this.#pause(140, token))) return false;
			}
			return true;
		};
		if (reset) {
			if (!sameCards(this.market, reset.slice(0, this.market.length))) this.market = [];
			if (!(await deal(reset)) || !(await this.#pause(320, token))) return;
			this.market = [];
			await tick();
			if (!(await this.#pause(300, token))) return;
		} else if (!sameCards(this.market, target.slice(0, this.market.length)) || this.market.length > target.length) {
			this.market = [];
			await tick();
			if (!(await this.#pause(300, token))) return;
		}
		if (!(await deal(target))) return;
		await this.#pause(220, token);
	}
}

function sameCards(market: readonly MarketCard[], cards: readonly TrainCard[]): boolean {
	return market.length === cards.length && market.every((card, index) => card.color === cards[index]);
}
