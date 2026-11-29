import { projectCuesForViewer, type AnimationCue, type PlayerId } from '@repo/game';
import { roomStreamEvent, type RoomCode, type RoomSnapshot, type RoomStreamEvent } from '@repo/shared/protocol';
import { StateFeed } from '@repo/shared/sync';
import { constants, createGzip } from 'node:zlib';
import { projectRoomSnapshot, type InternalRoomState } from './projection';

interface Subscriber {
	viewerId: PlayerId;
	feed: StateFeed<RoomSnapshot>;
	backlog: () => number;
	write: (bytes: Uint8Array) => void;
	end: () => void;
	dispose: () => void;
}

const encoder = new TextEncoder();
const HEARTBEAT = encoder.encode(': ping\n\n');
// A subscriber this many events behind has stopped reading; it reconnects and starts over from a snapshot.
const MAX_QUEUED_EVENTS = 8;

export class RoomStreams {
	private readonly subscribers = new Map<RoomCode, Set<Subscriber>>();
	private readonly heartbeat: ReturnType<typeof setInterval>;

	// Keeps quiet streams under the server idle timeout.
	constructor(heartbeatMs = 25_000) {
		this.heartbeat = setInterval(() => this.broadcast(() => HEARTBEAT), heartbeatMs);
		this.heartbeat.unref?.();
	}

	stop(): void {
		clearInterval(this.heartbeat);
	}

	/** A viewer's stream: its snapshot now, then a patch for every change published after. */
	create(room: InternalRoomState, viewerId: PlayerId, signal: AbortSignal, gzip = false): ReadableStream<Uint8Array> {
		let subscriber: Subscriber | undefined;
		const detach = () => {
			if (!subscriber) return;
			const current = subscriber;
			subscriber = undefined;
			this.remove(room.code, current);
			current.dispose();
		};
		return new ReadableStream({
			start: controller => {
				const feed = new StateFeed<RoomSnapshot>();
				subscriber = gzip
					? gzipSubscriber(controller, viewerId, feed, detach)
					: plainSubscriber(controller, viewerId, feed);
				let roomSubscribers = this.subscribers.get(room.code);
				if (!roomSubscribers) {
					roomSubscribers = new Set();
					this.subscribers.set(room.code, roomSubscribers);
				}
				roomSubscribers.add(subscriber);
				subscriber.write(encodeEvent(roomStreamEvent(feed.next(projectRoomSnapshot(room, viewerId))!)));
				signal.addEventListener('abort', detach, { once: true });
			},
			cancel: detach,
		});
	}

	/** Sends every viewer of the room what changed for them, with the cues of the change they may see. */
	publish(room: InternalRoomState, cues: readonly AnimationCue[] = []): void {
		const subscribers = this.subscribers.get(room.code);
		if (!subscribers) return;
		for (const subscriber of subscribers) {
			this.send(room.code, subscriber, () => {
				// Cues only ride on a change, and every published change moves the revision.
				const msg = subscriber.feed.next(projectRoomSnapshot(room, subscriber.viewerId));
				return msg && encodeEvent(roomStreamEvent(msg, projectCuesForViewer(cues, subscriber.viewerId)));
			});
		}
	}

	close(code: RoomCode, revision: number): void {
		const subscribers = this.subscribers.get(code);
		if (!subscribers) return;
		const payload = encodeEvent({ t: 'closed', code, revision });
		for (const subscriber of subscribers) {
			try {
				subscriber.write(payload);
				subscriber.end();
			} catch {}
		}
		this.subscribers.delete(code);
	}

	// Ends a former member's stream; its reconnect is then refused, which tells that client it is out.
	disconnect(code: RoomCode, viewerId: PlayerId): void {
		for (const subscriber of this.subscribers.get(code) ?? []) {
			if (subscriber.viewerId !== viewerId) continue;
			this.remove(code, subscriber);
			try {
				subscriber.end();
			} catch {}
		}
	}

	private broadcast(payload: () => Uint8Array): void {
		for (const [code, subscribers] of this.subscribers) {
			for (const subscriber of subscribers) this.send(code, subscriber, payload);
		}
	}

	private send(code: RoomCode, subscriber: Subscriber, payload: () => Uint8Array | null): void {
		try {
			if (subscriber.backlog() > MAX_QUEUED_EVENTS) {
				this.remove(code, subscriber);
				subscriber.end();
				return;
			}
			const bytes = payload();
			if (bytes) subscriber.write(bytes);
		} catch {
			this.remove(code, subscriber);
		}
	}

	private remove(code: RoomCode, subscriber: Subscriber): void {
		const subscribers = this.subscribers.get(code);
		if (!subscribers) return;
		subscribers.delete(subscriber);
		if (subscribers.size === 0) this.subscribers.delete(code);
	}
}

function plainSubscriber(
	controller: ReadableStreamDefaultController<Uint8Array>,
	viewerId: PlayerId,
	feed: StateFeed<RoomSnapshot>,
): Subscriber {
	return {
		viewerId,
		feed,
		backlog: () => -(controller.desiredSize ?? 0),
		write: bytes => controller.enqueue(bytes),
		end: () => controller.close(),
		dispose: () => {},
	};
}

// One gzip stream per connection, sync-flushed after every event: each event arrives immediately, and later events
// compress against the earlier ones. CompressionStream cannot flush mid-stream, which is why this uses node:zlib.
function gzipSubscriber(
	controller: ReadableStreamDefaultController<Uint8Array>,
	viewerId: PlayerId,
	feed: StateFeed<RoomSnapshot>,
	detach: () => void,
): Subscriber {
	const gzip = createGzip();
	let pending = 0;
	gzip.on('data', (chunk: Buffer) => {
		try {
			controller.enqueue(new Uint8Array(chunk));
		} catch {
			detach();
			gzip.destroy();
		}
	});
	gzip.on('end', () => {
		try {
			controller.close();
		} catch {}
	});
	return {
		viewerId,
		feed,
		backlog: () => pending - (controller.desiredSize ?? 0),
		write: bytes => {
			pending += 1;
			gzip.write(bytes);
			gzip.flush(constants.Z_SYNC_FLUSH, () => (pending -= 1));
		},
		end: () => gzip.end(),
		dispose: () => gzip.destroy(),
	};
}

function encodeEvent(event: RoomStreamEvent): Uint8Array {
	const id = event.t === 'closed' ? '' : `id: ${event.seq}\n`;
	return encoder.encode(`${id}event: ${event.t}\ndata: ${JSON.stringify(event)}\n\n`);
}
