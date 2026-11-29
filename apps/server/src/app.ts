import type { PlayerId } from '@repo/game';
import {
	CreateRoomRequestSchema,
	JoinRoomRequestSchema,
	RemovePlayerRequestSchema,
	SetReadyRequestSchema,
	SubmitGameActionRequestSchema,
	UpdateRoomSettingsRequestSchema,
	parseRequest,
	type RequestSchema,
} from '@repo/shared/schemas';
import { hashSessionToken, parseBearerToken } from './auth';
import { projectRoomSnapshot } from './projection';
import { RoomError, type RoomService } from './room-service';

export interface AppOptions {
	service: RoomService;
	uiBuildPath?: URL;
}

export function createRequestHandler({ service, uiBuildPath }: AppOptions) {
	const handle = routeRequest({ service, uiBuildPath });
	return async (request: Request): Promise<Response> => compressJson(request, await handle(request));
}

function acceptsGzip(request: Request): boolean {
	return request.headers.get('Accept-Encoding')?.includes('gzip') ?? false;
}

async function compressJson(request: Request, response: Response): Promise<Response> {
	if (!acceptsGzip(request) || !response.headers.get('Content-Type')?.startsWith('application/json')) return response;
	const body = await response.arrayBuffer();
	if (body.byteLength < 1024) return new Response(body, response);
	const headers = new Headers(response.headers);
	headers.set('Content-Encoding', 'gzip');
	headers.set('Vary', 'Accept-Encoding');
	headers.delete('Content-Length');
	return new Response(Bun.gzipSync(body), { status: response.status, headers });
}

const ROOM_ROUTE = /^\/api\/rooms\/([^/]+)(?:\/(join|leave|abandon|ready|settings|start|remove|actions|events))?$/;

function routeRequest({ service, uiBuildPath }: AppOptions) {
	/**
	 * The player behind the request's bearer token. No `Authorization` header is an anonymous caller; a header that
	 * does not name a live session is refused rather than treated as anonymous, so a client learns its token is gone.
	 */
	const authenticate = (request: Request): PlayerId | null => {
		if (!request.headers.has('Authorization')) return null;
		const token = parseBearerToken(request);
		const playerId = token ? service.resolveSession(hashSessionToken(token)) : null;
		if (!playerId) throw new RoomError('Your session is not valid. Join the room again.', 401);
		return playerId;
	};
	const requireAuth = (request: Request): PlayerId => {
		const playerId = authenticate(request);
		if (!playerId) throw new RoomError('Sign in with your session token.', 401);
		return playerId;
	};

	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		try {
			if (request.method === 'GET' && url.pathname === '/api/status') {
				return json({ ok: true, now: new Date().toISOString() });
			}

			if (request.method === 'GET' && url.pathname === '/api/rooms/current') {
				const playerId = authenticate(request);
				const room = playerId ? service.getCurrentRoom(playerId) : null;
				return json({ ok: true, room: room && playerId ? projectRoomSnapshot(room, playerId) : null });
			}

			if (request.method === 'POST' && url.pathname === '/api/rooms') {
				const playerId = authenticate(request);
				const body = await readBody(request, CreateRoomRequestSchema);
				const { room, credentials } = service.createRoom(playerId, body);
				const viewerId = credentials?.playerId ?? playerId!;
				return json(
					{ ok: true, room: projectRoomSnapshot(room, viewerId), ...(credentials ? { credentials } : {}) },
					201,
				);
			}

			const match = url.pathname.match(ROOM_ROUTE);
			if (match) {
				const code = decodeURIComponent(match[1]!);
				const command = match[2];

				if (request.method === 'POST' && command === 'join') {
					const playerId = authenticate(request);
					const body = await readBody(request, JoinRoomRequestSchema);
					const { room, credentials } = service.joinRoom(playerId, code, body);
					const viewerId = credentials?.playerId ?? playerId!;
					return json({ ok: true, room: projectRoomSnapshot(room, viewerId), ...(credentials ? { credentials } : {}) });
				}

				const playerId = requireAuth(request);
				if (request.method === 'GET' && !command) {
					return json({ ok: true, room: projectRoomSnapshot(service.getRoom(playerId, code), playerId) });
				}
				if (request.method === 'GET' && command === 'events') {
					const room = service.getRoom(playerId, code);
					const gzip = acceptsGzip(request);
					return new Response(service.streams.create(room, playerId, request.signal, gzip), {
						headers: {
							'Cache-Control': 'no-cache, no-transform',
							Connection: 'keep-alive',
							'Content-Type': 'text/event-stream',
							...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
						},
					});
				}
				if (request.method === 'POST') {
					switch (command) {
						case 'leave': {
							const room = service.leaveRoom(playerId, code);
							return json({ ok: true, room: room ? projectRoomSnapshot(room, playerId) : null });
						}
						case 'abandon':
							return json({ ok: true, room: projectRoomSnapshot(service.abandonRoom(playerId, code), playerId) });
						case 'ready': {
							const body = await readBody(request, SetReadyRequestSchema);
							return json({ ok: true, room: projectRoomSnapshot(service.setReady(playerId, code, body), playerId) });
						}
						case 'settings': {
							const body = await readBody(request, UpdateRoomSettingsRequestSchema);
							return json({
								ok: true,
								room: projectRoomSnapshot(service.updateSettings(playerId, code, body), playerId),
							});
						}
						case 'remove': {
							const body = await readBody(request, RemovePlayerRequestSchema);
							return json({
								ok: true,
								room: projectRoomSnapshot(service.removePlayer(playerId, code, body), playerId),
							});
						}
						case 'start':
							return json({ ok: true, room: projectRoomSnapshot(service.startRoom(playerId, code), playerId) });
						case 'actions': {
							const body = await readBody(request, SubmitGameActionRequestSchema);
							const room = service.submitGameAction(playerId, code, body);
							return json({ ok: true, room: projectRoomSnapshot(room, playerId), acceptedActionId: body.actionId });
						}
					}
				}
			}

			if (url.pathname.startsWith('/api/')) return json({ ok: false, error: 'Not found' }, 404);
			if (!uiBuildPath) return new Response('UI build not found.', { status: 404 });
			return await staticFile(uiBuildPath, url.pathname, request);
		} catch (error) {
			if (error instanceof RoomError) return json({ ok: false, error: error.message }, error.status);
			if (error instanceof URIError) return json({ ok: false, error: 'Not found' }, 404);
			console.error(error);
			return json({ ok: false, error: 'Internal server error.' }, 500);
		}
	};
}

async function readBody<T>(request: Request, schema: RequestSchema<T>): Promise<T> {
	const raw: unknown = await request.json().catch(() => undefined);
	const parsed = parseRequest(schema, raw);
	if (!parsed.ok) throw new RoomError(parsed.error, 400);
	return parsed.value;
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status });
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
