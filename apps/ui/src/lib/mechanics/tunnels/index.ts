import type { MechanicUi } from '..';
import TunnelLayer from './TunnelLayer.svelte';
import TunnelPanel from './TunnelPanel.svelte';

export const tunnelsUi: MechanicUi = {
	BoardLayer: TunnelLayer,
	PhasePanel: TunnelPanel,
	describePhase(view) {
		if (view.phase.type !== 'mechanic' || view.phase.frame.t !== 'wait-tunnel') return undefined;
		const digger = view.players.find(player => player.id === view.currentPlayerId);
		return view.currentPlayerId === view.viewerId ? 'Pay for the tunnel or give up' : `${digger?.name} digs a tunnel`;
	},
};
