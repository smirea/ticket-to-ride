import { parseGameHistoryEntry } from '@repo/shared/room';
import { handleGameReport } from '@stefan.inc/game-networking';
import type { GamesStore } from './games-store';

export interface AppOptions {
	uiBuildPath?: URL;
	games?: GamesStore;
}

/**
 * The server holds no active games: a table lives in its players' browsers, which meet through the signaling Worker.
 * This answers the status check, stores finished games reported idempotently under `/api/games`, and serves the built
 * UI for `bun run start`.
 */
export function createRequestHandler({ uiBuildPath, games }: AppOptions) {
	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		try {
			if (request.method === 'GET' && url.pathname === '/api/status') {
				return Response.json({ ok: true, now: new Date().toISOString() });
			}
			if (games) {
				const reported = await handleGameReport(request, {
					parse: parseGameHistoryEntry,
					save: (id, entry) => games.save(id, entry),
				});
				if (reported) return reported;
				if (request.method === 'GET' && url.pathname === '/api/games') {
					return Response.json({ games: games.list() });
				}
			}
			if (url.pathname.startsWith('/api/')) return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
			if (!uiBuildPath) return new Response('UI build not found.', { status: 404 });
			return await staticFile(uiBuildPath, url.pathname, request);
		} catch (error) {
			if (error instanceof URIError) return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
			console.error(error);
			return Response.json({ ok: false, error: 'Internal server error.' }, { status: 500 });
		}
	};
}

function acceptsGzip(request: Request): boolean {
	return request.headers.get('Accept-Encoding')?.includes('gzip') ?? false;
}

async function staticFile(uiBuildPath: URL, pathname: string, request: Request): Promise<Response> {
	const path = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
	const fileUrl = new URL(`.${path}`, uiBuildPath);
	if (path.includes('\0') || !fileUrl.href.startsWith(uiBuildPath.href))
		return new Response('Not found', { status: 404 });
	const file = Bun.file(fileUrl);
	if (await file.exists()) return cachedFile(file, cacheControl(path), request);
	// Only page routes fall back to the SPA shell; a missing asset must not come back as HTML.
	if (/\.[a-z0-9]+$/i.test(path) || path.startsWith('/_app/') || path.startsWith('/game-assets/')) {
		return new Response('Not found', { status: 404 });
	}

	const index = Bun.file(new URL('./index.html', uiBuildPath));
	if (await index.exists()) return cachedFile(index, 'no-cache', request);

	return new Response('UI build not found. Run `bun run build` or use `bun run dev`.', { status: 404 });
}

// Game assets keep stable names across builds, so they get a week plus revalidation instead of immutable.
function cacheControl(path: string): string {
	if (path.startsWith('/_app/immutable/')) return 'public, max-age=31536000, immutable';
	if (path.startsWith('/game-assets/')) return 'public, max-age=604800, stale-while-revalidate=2592000';
	return 'no-cache';
}

const COMPRESSIBLE = /\.(?:js|css|html|json|svg|txt)$/;
const gzipCache = new Map<string, { modified: number; body: Uint8Array<ArrayBuffer> }>();

async function cachedFile(file: ReturnType<typeof Bun.file>, cache: string, request: Request): Promise<Response> {
	const lastModified = new Date(Math.floor(file.lastModified / 1000) * 1000);
	const headers: Record<string, string> = {
		'Cache-Control': cache,
		'Last-Modified': lastModified.toUTCString(),
		Vary: 'Accept-Encoding',
	};
	const since = request.headers.get('If-Modified-Since');
	if (since && Date.parse(since) >= lastModified.getTime()) return new Response(null, { status: 304, headers });
	const path = file.name ?? '';
	if (file.size < 1024 || !COMPRESSIBLE.test(path) || !acceptsGzip(request)) {
		return new Response(file, { headers });
	}
	let compressed = gzipCache.get(path);
	if (compressed?.modified !== file.lastModified) {
		compressed = { modified: file.lastModified, body: Bun.gzipSync(await file.bytes()) };
		gzipCache.set(path, compressed);
	}
	return new Response(compressed.body, {
		headers: { ...headers, 'Content-Encoding': 'gzip', 'Content-Type': file.type },
	});
}
