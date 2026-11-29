import type { AnimationCue } from '@repo/game';
import { roomStateMsg, type RoomSnapshot, type RoomStreamEvent } from '@repo/shared/protocol';
import { StateMirror } from '@repo/shared/sync';
import { authorizationHeader, clearSessionCredentials, roomPath, RoomApiError } from './room-client';

export type RoomStreamStatus = 'connecting' | 'live' | 'retrying' | 'offline' | 'closed';

export interface RoomStreamHandlers {
	// The room after each change, with the cues that animate it, already projected for this viewer.
	onupdate: (room: RoomSnapshot, cues: readonly AnimationCue[]) => void;
	onstatus: (status: RoomStreamStatus) => void;
	// The server refused the stream (401, 403, 404): the session is gone or this player left the room.
	onrefused: (error: RoomApiError) => void;
	// A patch arrived out of order; the stream reconnects for a fresh snapshot, and the page may refetch meanwhile.
	onresync?: () => void;
}

export interface RoomStream {
	reconnect(): void;
	close(): void;
}

// Heartbeats arrive every 25 seconds; a connection quiet for longer than this is dead.
const SILENCE_MS = 70_000;
const MAX_BACKOFF_MS = 30_000;

type Frame = { event: string; data: string };

/** Splits an SSE byte stream into its `event:` / `data:` frames. Comments (heartbeats) are skipped. */
export function sseParser(onframe: (frame: Frame) => void): (chunk: string) => void {
	let buffer = '';
	return chunk => {
		buffer += chunk.replace(/\r\n?/g, '\n');
		for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
			const block = buffer.slice(0, end);
			buffer = buffer.slice(end + 2);
			let event = 'message';
			const data: string[] = [];
			for (const line of block.split('\n')) {
				if (!line || line.startsWith(':')) continue;
				const colon = line.indexOf(':');
				const field = colon < 0 ? line : line.slice(0, colon);
				const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
				if (field === 'event') event = value;
				else if (field === 'data') data.push(value);
			}
			if (data.length) onframe({ event, data: data.join('\n') });
		}
	};
}

/**
 * Follows a room over `GET /api/rooms/:code/events`, authenticated with the session's bearer token. Each connection
 * starts with a snapshot and continues with patches, applied through a `StateMirror` so unchanged parts of the room
 * keep their identity. Network drops reconnect with exponential backoff.
 */
export function openRoomStream(code: string, handlers: RoomStreamHandlers): RoomStream {
	const mirror = new StateMirror<RoomSnapshot>();
	let controller: AbortController | undefined;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let silenceTimer: ReturnType<typeof setTimeout> | undefined;
	let attempt = 0;
	let stopped = false;

	const stop = (status: RoomStreamStatus) => {
		stopped = true;
		clearTimeout(retryTimer);
		clearTimeout(silenceTimer);
		controller?.abort();
		handlers.onstatus(status);
	};

	const schedule = () => {
		if (stopped) return;
		clearTimeout(retryTimer);
		const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
		handlers.onstatus(offline ? 'offline' : 'retrying');
		const delay = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** attempt);
		attempt += 1;
		retryTimer = setTimeout(connect, delay);
	};

	const handle = (event: RoomStreamEvent, restart: () => void) => {
		if (event.t === 'closed') {
			stop('closed');
			return;
		}
		const msg = roomStateMsg(event);
		if (!msg) return;
		const room = mirror.apply(msg);
		if (room === 'lost') {
			mirror.reset();
			handlers.onresync?.();
			restart();
			return;
		}
		if (event.t === 'snapshot') {
			attempt = 0;
			handlers.onstatus('live');
		}
		handlers.onupdate(room, event.cues ?? []);
	};

	async function connect() {
		if (stopped) return;
		controller?.abort();
		const current = new AbortController();
		controller = current;
		clearTimeout(silenceTimer);
		const restart = () => {
			if (controller !== current) return;
			current.abort();
			void connect();
		};
		const watch = () => {
			clearTimeout(silenceTimer);
			silenceTimer = setTimeout(() => {
				if (controller === current) {
					current.abort();
					schedule();
				}
			}, SILENCE_MS);
		};
		handlers.onstatus('connecting');
		const authorization = authorizationHeader();
		if (!authorization) {
			stop('closed');
			handlers.onrefused(new RoomApiError('Join this room from the lobby first.', 401));
			return;
		}
		try {
			const response = await fetch(roomPath(code, 'events'), {
				headers: { Accept: 'text/event-stream', Authorization: authorization },
				cache: 'no-store',
				signal: current.signal,
			});
			if ([401, 403, 404].includes(response.status)) {
				if (response.status === 401) clearSessionCredentials();
				const body: unknown = await response.json().catch(() => undefined);
				const message =
					typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
						? body.error
						: 'This room is not available to you.';
				stop('closed');
				handlers.onrefused(new RoomApiError(message, response.status));
				return;
			}
			if (!response.ok || !response.body) throw new Error(`The room stream answered ${response.status}.`);
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			const parse = sseParser(frame => {
				let event: RoomStreamEvent;
				try {
					event = JSON.parse(frame.data) as RoomStreamEvent;
				} catch {
					return;
				}
				if (controller === current) handle(event, restart);
			});
			watch();
			for (;;) {
				const { value, done } = await reader.read();
				if (done || controller !== current) break;
				watch();
				parse(value);
			}
			if (controller === current && !stopped) schedule();
		} catch {
			if (controller === current && !stopped && !current.signal.aborted) schedule();
		}
	}

	void connect();
	return {
		reconnect() {
			if (stopped) return;
			attempt = 0;
			clearTimeout(retryTimer);
			void connect();
		},
		close() {
			stopped = true;
			clearTimeout(retryTimer);
			clearTimeout(silenceTimer);
			controller?.abort();
		},
	};
}
