import type { PlayerColor, TrainCard } from '@repo/game';

/*
 * Typed names for the tokens in `src/routes/theme.css`, linking `@repo/game` ids to them. Values stay in the CSS;
 * SVG attributes and inline styles take `cssVar(...)`, and code that needs a number reads it with `motionMs`.
 */

export type Token = `--${string}`;

export const cssVar = (token: Token): string => `var(${token})`;

export const PLAYER_TOKENS: Readonly<Record<PlayerColor, { piece: Token; ink: Token }>> = {
	red: { piece: '--player-red', ink: '--player-red-ink' },
	blue: { piece: '--player-blue', ink: '--player-blue-ink' },
	green: { piece: '--player-green', ink: '--player-green-ink' },
	yellow: { piece: '--player-yellow', ink: '--player-yellow-ink' },
	black: { piece: '--player-black', ink: '--player-black-ink' },
};

export type RoutePaint = TrainCard | 'gray';

export const ROUTE_TOKENS: Readonly<Record<RoutePaint, Token>> = {
	red: '--route-red',
	orange: '--route-orange',
	yellow: '--route-yellow',
	green: '--route-green',
	blue: '--route-blue',
	purple: '--route-purple',
	black: '--route-black',
	white: '--route-white',
	gray: '--route-gray',
	locomotive: '--route-locomotive',
};

export const CARD_TOKENS: Readonly<Record<TrainCard | 'back', Token>> = {
	red: '--card-red',
	orange: '--card-orange',
	yellow: '--card-yellow',
	green: '--card-green',
	blue: '--card-blue',
	purple: '--card-purple',
	black: '--card-black',
	white: '--card-white',
	locomotive: '--card-locomotive',
	back: '--card-back',
};

export const CARD_LABELS: Readonly<Record<TrainCard, string>> = {
	red: 'Red',
	orange: 'Orange',
	yellow: 'Yellow',
	green: 'Green',
	blue: 'Blue',
	purple: 'Purple',
	black: 'Black',
	white: 'Ivory',
	locomotive: 'Wild locomotive',
};

export const MOTION_TOKENS = {
	fast: '--duration-fast',
	standard: '--duration-standard',
	deliberate: '--duration-deliberate',
	flight: '--duration-flight',
} as const satisfies Record<string, Token>;

export const EASE_TOKENS = { paper: '--ease-paper', flight: '--ease-flight' } as const satisfies Record<string, Token>;

export const Z_TOKENS = {
	raised: '--z-raised',
	sidebar: '--z-sidebar',
	tray: '--z-tray',
	choosing: '--z-choosing',
	ticketSheet: '--z-ticket-sheet',
	header: '--z-header',
	phasePanel: '--z-phase-panel',
	toast: '--z-toast',
	journal: '--z-journal',
	debug: '--z-debug',
	inspector: '--z-inspector',
	celebration: '--z-celebration',
	payment: '--z-payment',
	flight: '--z-flight',
	claimFlight: '--z-claim-flight',
	hint: '--z-hint',
} as const satisfies Record<string, Token>;

/** A player's railway color: `piece` for trains and stations on the board, `ink` for plaques and text. */
export function playerColor(color: PlayerColor, role: 'piece' | 'ink' = 'piece'): string {
	return cssVar(PLAYER_TOKENS[color][role]);
}

export function routeColor(paint: RoutePaint): string {
	return cssVar(ROUTE_TOKENS[paint]);
}

export function cardColor(card: TrainCard | 'back'): string {
	return cssVar(CARD_TOKENS[card]);
}

const motionCache = new Map<string, number>();

/** A motion duration in milliseconds, read from the theme once. */
export function motionMs(name: keyof typeof MOTION_TOKENS): number {
	const cached = motionCache.get(name);
	if (cached !== undefined) return cached;
	const raw =
		typeof document === 'undefined'
			? ''
			: getComputedStyle(document.documentElement).getPropertyValue(MOTION_TOKENS[name]).trim();
	const value = raw.endsWith('ms') ? Number.parseFloat(raw) : raw.endsWith('s') ? Number.parseFloat(raw) * 1000 : NaN;
	if (!Number.isFinite(value)) throw new Error(`The theme has no duration ${MOTION_TOKENS[name]}.`);
	motionCache.set(name, value);
	return value;
}
