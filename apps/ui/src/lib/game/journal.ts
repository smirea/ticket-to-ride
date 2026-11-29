import {
	describeMechanicEvent,
	formatGameEvent,
	getTicket,
	routeName,
	type DestinationTicket,
	type MechanicEvent,
	type PlayerView,
	type ProjectedGameEvent,
	type PublicPlayerView,
	type TrainCard,
	type TrainColor,
} from '@repo/game';

export type JournalRow = {
	id: number;
	player?: PublicPlayerView;
	turnNumber?: number;
	text: string;
	kind: 'draws' | 'claim' | 'tickets' | 'mechanic' | 'note' | 'score';
	cards?: (TrainCard | 'deck')[];
	count?: number;
	routeId?: string;
	tickets?: DestinationTicket[];
	points?: number;
	ticketOffer?: boolean;
	payment?: { color: TrainColor; cars: number; locomotives: number };
};

function eventRow(event: ProjectedGameEvent, id: number, view: PlayerView): JournalRow {
	const player = 'playerId' in event ? view.players.find(player => player.id === event.playerId) : undefined;
	const row: JournalRow = {
		id,
		player,
		turnNumber: 'turnNumber' in event ? event.turnNumber : undefined,
		text: formatGameEvent(event, view),
		kind: 'note',
	};
	switch (event.type) {
		case 'draw-face-up':
			return { ...row, kind: 'draws', text: 'drew', cards: [event.card] };
		case 'draw-train-deck':
			return { ...row, kind: 'draws', text: 'drew', cards: ['deck'] };
		case 'claim-route':
			return {
				...row,
				kind: 'claim',
				text: routeName(view, event.routeId),
				routeId: event.routeId,
				points: event.points,
				payment: { color: event.paymentColor, cars: event.cars, locomotives: event.locomotives },
			};
		case 'draw-destination-tickets':
			return { ...row, kind: 'tickets', text: 'drew', count: event.count, ticketOffer: true };
		case 'keep-tickets':
			return {
				...row,
				kind: 'tickets',
				text: 'kept',
				count: event.count,
				tickets: event.ticketIds?.flatMap(id => getTicket(view, id) ?? []),
			};
		default: {
			const phrase = player ? describeMechanicEvent(event as MechanicEvent, view) : undefined;
			if (!phrase) return row;
			// Mechanic events that name a route (tunnels, doubled routes) preview it like a claim row does.
			const routeId = 'routeId' in event && typeof event.routeId === 'string' ? event.routeId : undefined;
			return { ...row, kind: 'mechanic', text: phrase, ...(routeId ? { routeId } : {}) };
		}
	}
}

export function journalRows(view: PlayerView): JournalRow[] {
	const grouped: JournalRow[] = [];
	for (const [id, event] of view.events.entries()) {
		const row = eventRow(event, id, view);
		const previous = grouped.at(-1);
		const sameTurn = row.player && previous?.player?.id === row.player.id && row.turnNumber === previous.turnNumber;
		if (sameTurn && previous.kind === 'draws' && row.kind === 'draws' && previous.cards?.length === 1) {
			previous.cards.push(...(row.cards ?? []));
		} else if (
			sameTurn &&
			previous.kind === 'tickets' &&
			previous.ticketOffer &&
			row.kind === 'tickets' &&
			!row.ticketOffer
		) {
			grouped[grouped.length - 1] = { ...row, id: previous.id };
		} else {
			grouped.push(row);
		}
	}
	for (const [index, result] of (view.finalResults ?? []).entries()) {
		grouped.push({
			id: view.events.length + index,
			kind: 'score',
			player: view.players.find(player => player.id === result.playerId),
			text: 'Final score',
			points: result.finalScore,
		});
	}
	return grouped.reverse();
}
