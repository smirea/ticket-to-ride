import type { MapMechanic } from '../maps/types';
import { bulletTrainMechanic } from './bullet-trains';
import { mandalas } from './mandalas';
import { stations } from './stations';
import { tunnels } from './tunnels';
import { stocks } from './stocks';
import { terrainCards } from './terrain-cards';
import type { Mechanic } from './types';

// One import and one entry per line: git merges this file with the union driver (.gitattributes), so parallel
// branches that each add an entry merge cleanly.
// A map can only be registered once every mechanic in its map.json has an entry here.
// A function, not a constant: maps resolve it lazily, after every mechanic module has run (see maps/define.ts).
export function mechanicRegistry(): Partial<Record<MapMechanic, Mechanic>> {
	return {
		// Printed locomotive spaces are a core payment rule (`Route.locomotives`), so ferries need no hooks.
		ferries: { id: 'ferries' },
		mandalas,
		stations,
		tunnels,
		stocks,
		'terrain-cards': terrainCards,
		'bullet-trains': bulletTrainMechanic,
	};
}
