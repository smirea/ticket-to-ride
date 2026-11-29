import { PLAYER_COLORS, type AnimationCue } from '@repo/game';
import { z } from 'zod';
import type { CreateRoomRequest, JoinRoomRequest, RoomMsg } from './protocol';
import type { RoomCommand } from './room';

export type RequestSchema<T> = z.ZodType<T>;

export const ACTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const name = z
	.string()
	.trim()
	.min(1, 'name must contain 1 to 32 characters.')
	.max(32, 'name must contain 1 to 32 characters.');
const color = z.enum(PLAYER_COLORS, 'color must be a player color.');
const mapId = z.string().min(1).max(64);
const maxPlayers = z.literal([2, 3, 4, 5], 'maxPlayers must be from 2 to 5.');
const debugSeed = z
	.string()
	.trim()
	.min(1, 'debugSeed must contain 1 to 80 characters.')
	.max(80, 'debugSeed must contain 1 to 80 characters.');

const settings = z.strictObject({
	mapId: mapId.optional(),
	maxPlayers: maxPlayers.optional(),
	debugSeed: debugSeed.optional(),
});

export const JoinRoomRequestSchema = z.strictObject({ name, color }) satisfies z.ZodType<JoinRoomRequest>;

export const CreateRoomRequestSchema = z.strictObject({
	name,
	color,
	settings: settings.optional(),
}) satisfies z.ZodType<CreateRoomRequest>;

/** The game action inside stays `unknown` here: the room parses it with `validateCommand`. */
export const RoomCommandSchema = z.discriminatedUnion('type', [
	z.strictObject({ type: z.literal('join'), profile: JoinRoomRequestSchema }),
	z.strictObject({ type: z.literal('leave') }),
	z.strictObject({ type: z.literal('abandon') }),
	z.strictObject({ type: z.literal('ready'), ready: z.boolean('ready must be a boolean.') }),
	z.strictObject({ type: z.literal('settings'), settings }),
	z.strictObject({ type: z.literal('remove'), playerId: z.string().min(1).max(64) }),
	z.strictObject({ type: z.literal('start') }),
	z.strictObject({
		type: z.literal('action'),
		expectedRevision: z.int('expectedRevision must be a revision.').min(1, 'expectedRevision must be a revision.'),
		actionId: z.string().regex(ACTION_ID_PATTERN, 'actionId is invalid.'),
		action: z.unknown(),
	}),
]) satisfies z.ZodType<RoomCommand>;

const requestId = z.string().min(1).max(64);

// A plain union: two of these share the tag `result`, which a discriminated union does not take.
const RoomMsgSchema = z.union([
	z.strictObject({ t: z.literal('request'), id: requestId, command: RoomCommandSchema }),
	z.strictObject({ t: z.literal('result'), id: requestId, ok: z.literal(true) }),
	z.strictObject({ t: z.literal('result'), id: requestId, ok: z.literal(false), error: z.string(), status: z.int() }),
	// Cues come from the host, which made them with the engine.
	z.strictObject({ t: z.literal('cues'), revision: z.int().min(1), cues: z.array(z.custom<AnimationCue>()) }),
]);

/** Parses a request, or returns one readable message naming what is wrong with it. */
export function parseRequest<T>(
	schema: RequestSchema<T>,
	raw: unknown,
): { ok: true; value: T } | { ok: false; error: string } {
	const result = schema.safeParse(raw);
	if (result.success) return { ok: true, value: result.data };
	const issue = result.error.issues[0]!;
	const path = issue.path.join('.');
	return { ok: false, error: path && !issue.message.startsWith(path) ? `${path}: ${issue.message}` : issue.message };
}

/** The boundary for everything a browser is sent across the table. Throws on anything that is not a `RoomMsg`. */
export function parseRoomMsg(raw: unknown): RoomMsg {
	return RoomMsgSchema.parse(raw) as RoomMsg;
}
