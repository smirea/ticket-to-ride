import { viewShareChoices } from '@repo/game';
import type { MechanicUi } from '..';
import ShareBadge from './ShareBadge.svelte';
import StockChoice from './StockChoice.svelte';
import StockPortfolio from './StockPortfolio.svelte';

export const stocksUi: MechanicUi = {
	ClaimOptions: StockChoice,
	needsClaimChoice: (view, route) => viewShareChoices(view, route).length > 1,
	SidebarPanel: StockPortfolio,
	PlayerBadge: ShareBadge,
};
