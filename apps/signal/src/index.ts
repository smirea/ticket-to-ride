import { handleSignal, SignalHub, type SignalEnv } from '@stefan.inc/game-networking/worker';

export { SignalHub };

/**
 * Only introduces the browsers at a table to one another; the game never passes through it. It runs open: knowing a
 * room's code is what lets a player in.
 */
export default {
	fetch: (request, env) => handleSignal(request, env, { open: true }),
} satisfies ExportedHandler<SignalEnv>;
