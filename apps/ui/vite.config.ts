import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { env } from 'node:process';
import { defineConfig } from 'vite';

if (!env.UI_URL) throw new Error('UI_URL is not set');
if (!env.UI_PORT) throw new Error('UI_PORT is not set');
if (!env.SERVER_URL) throw new Error('SERVER_URL is not set');
if (!env.SIGNAL_URL) throw new Error('SIGNAL_URL is not set');
if (!env.DEV_SIGNAL_PORT) throw new Error('DEV_SIGNAL_PORT is not set');

const uiPort = Number(env.UI_PORT);
if (Number.isNaN(uiPort)) throw new Error('UI_PORT must be a valid number');
const uiHost = new URL(env.UI_URL).hostname;

export default defineConfig(({ command }) => ({
	plugins: [tailwindcss(), sveltekit()],
	define: {
		// The dev server passes `/signal` to its own Worker, so a browser on another machine reaches it through the page's host.
		__SIGNAL_URL__: JSON.stringify(command === 'serve' ? '/signal' : env.SIGNAL_URL),
	},
	optimizeDeps: {
		exclude: ['phosphor-svelte'],
	},
	server: {
		allowedHosts: [uiHost],
		clearScreen: false,
		port: uiPort,
		strictPort: true,
		proxy: {
			'/api': {
				target: env.SERVER_URL,
				changeOrigin: true,
				secure: false,
			},
			'/signal': {
				target: `http://127.0.0.1:${env.DEV_SIGNAL_PORT}`,
				ws: true,
				rewrite: path => path.replace(/^\/signal\/?/, '/'),
			},
		},
	},
}));
