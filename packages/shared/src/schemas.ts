import { PLAYER_COLORS } from '@repo/game';
import { z } from 'zod';
import type {
	CreateRoomRequest,
	JoinRoomRequest,
	RemovePlayerRequest,
	SetReadyRequest,
	SubmitGameActionRequest,
	UpdateRoomSettingsRequest,
} from './protocol';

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

const settingsShape = { mapId: mapId.optional(), maxPlayers: maxPlayers.optional(), debugSeed: debugSeed.optional() };

export const JoinRoomRequestSchema = z.strictObject({ name, color }) satisfies z.ZodType<JoinRoomRequest>;

export const CreateRoomRequestSchema = z.strictObject({
	name,
	color,
	settings: z.strictObject(settingsShape).optional(),
}) satisfies z.ZodType<CreateRoomRequest>;

export const UpdateRoomSettingsRequestSchema = z.strictObject(
	settingsShape,
) satisfies z.ZodType<UpdateRoomSettingsRequest>;

export const SetReadyRequestSchema = z.strictObject({
	ready: z.boolean('ready must be a boolean.'),
}) satisfies z.ZodType<SetReadyRequest>;

export const RemovePlayerRequestSchema = z.strictObject({
	playerId: z.string().min(1).max(64),
}) satisfies z.ZodType<RemovePlayerRequest>;

export const SubmitGameActionRequestSchema = z.strictObject({
	expectedRevision: z.int('expectedRevision must be a revision.').min(1, 'expectedRevision must be a revision.'),
	actionId: z.string().regex(ACTION_ID_PATTERN, 'actionId is invalid.'),
	action: z.unknown(),
}) satisfies z.ZodType<SubmitGameActionRequest>;

/** Parses a request body, or returns one readable message naming what is wrong with it. */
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
