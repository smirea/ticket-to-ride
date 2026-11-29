import type { PlayerId } from '@repo/game';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

function randomBase64Url(bytes: number): string {
	return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');
}

export function hashSessionToken(token: string): string {
	return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}

/** A new identity: the public player id other players see, and the secret token only its owner holds. */
export function mintSession(): { playerId: PlayerId; sessionToken: string; tokenHash: string } {
	const sessionToken = randomBase64Url(32);
	return { playerId: `p_${randomBase64Url(9)}`, sessionToken, tokenHash: hashSessionToken(sessionToken) };
}

/**
 * The session token of `Authorization: Bearer <token>`, or null when there is none or it is malformed. Credentials
 * are read from this header only, so they never sit in a URL or a log of one.
 */
export function parseBearerToken(request: Request): string | null {
	const match = request.headers.get('Authorization')?.match(/^Bearer +(\S+)$/i);
	return match && TOKEN_PATTERN.test(match[1]!) ? match[1]! : null;
}
