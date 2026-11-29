declare global {
	namespace App {}

	/** Where the signaling Worker answers: `/signal` under the dev server, `SIGNAL_URL` in a build. */
	const __SIGNAL_URL__: string;
}

export {};
