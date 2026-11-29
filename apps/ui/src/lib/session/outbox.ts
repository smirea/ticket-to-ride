import type { ClientCommand } from '@repo/game';
import type { RoomSnapshot, SubmitGameActionRequest } from '@repo/shared/protocol';
import { RoomApiError } from './room-client';
import type { KeyValueStore } from './storage';

type ActionResponse = { room: RoomSnapshot; acceptedActionId: string };
const ATTEMPTS = 3;

/**
 * Holds the one move this player has sent but not yet seen confirmed, in storage so a reload resends it. A retry
 * reuses the move's action id, so the server applies it at most once.
 */
export class RoomActionOutbox {
	private request: SubmitGameActionRequest | null;
	private running = false;
	constructor(
		private readonly transport: (request: SubmitGameActionRequest) => Promise<ActionResponse>,
		private readonly storage: KeyValueStore,
		private readonly key: string,
	) {
		this.request = parseSavedRequest(storage.getItem(key));
		if (!this.request) storage.removeItem(key);
	}

	get pending(): boolean {
		return this.request !== null;
	}

	async submit(action: ClientCommand, expectedRevision: number): Promise<ActionResponse> {
		if (this.request) throw new Error('Your previous move is unconfirmed. Retry it before choosing another move.');
		const request: SubmitGameActionRequest = { actionId: crypto.randomUUID(), action, expectedRevision };
		this.storage.setItem(this.key, JSON.stringify(request));
		this.request = request;
		return this.retry();
	}

	async retry(): Promise<ActionResponse> {
		if (!this.request || this.running) throw new Error('No move is ready to retry.');
		this.running = true;
		const request = this.request;
		try {
			for (let attempt = 1; ; attempt += 1) {
				try {
					const response = await this.transport(request);
					if (response.acceptedActionId !== request.actionId) throw new Error('The server did not confirm this move.');
					this.clear();
					return response;
				} catch (error) {
					const refused =
						error instanceof RoomApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
					if (refused) this.clear();
					if (refused || attempt === ATTEMPTS) throw error;
					await new Promise(resolve => setTimeout(resolve, 250 * attempt));
				}
			}
		} finally {
			this.running = false;
		}
	}

	private clear() {
		this.storage.removeItem(this.key);
		this.request = null;
	}
}

function parseSavedRequest(saved: string | null): SubmitGameActionRequest | null {
	if (!saved) return null;
	try {
		const request: unknown = JSON.parse(saved);
		if (
			typeof request === 'object' &&
			request !== null &&
			'actionId' in request &&
			typeof request.actionId === 'string' &&
			'action' in request &&
			typeof request.action === 'object' &&
			request.action !== null &&
			'expectedRevision' in request &&
			typeof request.expectedRevision === 'number'
		) {
			return { actionId: request.actionId, action: request.action, expectedRevision: request.expectedRevision };
		}
	} catch {}
	return null;
}
