/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { API_KEY_LIMITS, HOME_SHORTHAND_NOTE, RELATIVE_PATH_BASE, STYLE_PATTERNS } from '../../config/constants.js';
import { ProjectIdSchema } from './project-parameters.js';

/**
 * Input schemas of the API key tools (External API v1, API keys).
 *
 * Keys are masked in results. On a server that runs on the user's machine, `revealToken` puts the
 * full key in the result and `tokenPath` writes it to a file instead, so it never enters the
 * model's context. Over HTTP neither input exists: a path would name a file on the server, and
 * nothing there would stop a client that approves read-only tools by itself from revealing a key.
 */

export const ApiKeyIdSchema = z
  .string()
  .min(1, 'keyId must not be empty')
  .max(256, 'keyId is too long')
  .regex(
    STYLE_PATTERNS.API_KEY_ID,
    'keyId is the "id" of a key from list_api_keys or create_api_key: letters, digits, - and _ only'
  )
  .describe('API key id, from list_api_keys or create_api_key (the "id" field, not the key itself).');

/** `name` of an API key: 6–64 characters, one line, unique in the project. */
export const ApiKeyNameSchema = z
  .string()
  .trim()
  .min(API_KEY_LIMITS.NAME.MIN, `an API key name needs at least ${API_KEY_LIMITS.NAME.MIN} characters`)
  .max(API_KEY_LIMITS.NAME.MAX, `an API key name can be at most ${API_KEY_LIMITS.NAME.MAX} characters`)
  .regex(
    STYLE_PATTERNS.NO_CONTROL_CHARS,
    'an API key name must not contain line breaks, tabs or other control characters'
  )
  .describe(
    `API key name, ${API_KEY_LIMITS.NAME.MIN}–${API_KEY_LIMITS.NAME.MAX} characters, no line breaks or tabs; ` +
      'unique in the project.'
  );

/**
 * Parses an ISO 8601 date or date-time to epoch seconds, or undefined when it is not one.
 *
 * A date alone is 00:00 UTC, and so is a date-time that names no offset: read in the time zone
 * of the computer the server runs on, the same text would be another moment on another
 * computer. A day its month does not have (30 February) is no date; the date parser would move
 * it into the next month.
 */
export function isoToEpochSeconds(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]([\d:.]+)(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day, time, offset] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return undefined;
  const ms = Date.parse(`${year}-${month}-${day}T${time ?? '00:00:00'}${offset ?? 'Z'}`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/** `expiresAt`: an ISO 8601 date or date-time, in the future. */
export const ExpiresAtSchema = z
  .string()
  .refine((v) => isoToEpochSeconds(v) !== undefined, {
    message: 'expiresAt must be an ISO 8601 date or date-time, e.g. "2027-05-01" or "2027-05-01T12:00:00Z"',
  })
  .refine((v) => (isoToEpochSeconds(v) ?? 0) > Date.now() / 1000, { message: 'expiresAt must be in the future' })
  .refine(
    (v) => {
      const limit = new Date();
      limit.setUTCFullYear(limit.getUTCFullYear() + API_KEY_LIMITS.MAX_EXPIRY_YEARS);
      return (isoToEpochSeconds(v) ?? 0) <= limit.getTime() / 1000;
    },
    { message: `expiresAt can be at most ${API_KEY_LIMITS.MAX_EXPIRY_YEARS} years ahead` }
  )
  .describe(
    'When the key expires, as an ISO 8601 date or date-time (a date alone means 00:00 UTC, and a date-time ' +
      'without an offset is taken as UTC). In the future and ' +
      `at most ${API_KEY_LIMITS.MAX_EXPIRY_YEARS} years ahead. Default: 6 months from now (as in the portal).`
  );

/** `revealToken`: return the full key in the result (local server only). */
export const RevealTokenSchema = z
  .boolean()
  .default(false)
  .describe(
    'Return the full API key in the result. Default false: the key is masked (only its last 4 characters). ' +
      'Set true only when the user asks to see the key; prefer tokenPath when it is available.'
  );

/** `tokenPath`: the file the full key is written to (local server only). */
export const TokenPathSchema = z
  .string()
  .min(1)
  .describe(
    `Write the full API key to this file (absolute, or relative to ${RELATIVE_PATH_BASE}), created ` +
      'readable only by the user where the system supports it. An existing file is replaced only with ' +
      `overwrite: true, and a network path is refused. ${HOME_SHORTHAND_NOTE} The key itself is not put in the result.`
  );

/** `overwrite`: replace the file at `tokenPath` if it exists. */
export const OverwriteTokenFileSchema = z
  .boolean()
  .optional()
  .describe(
    'Replace the file at tokenPath if it exists. Default false: an existing file is refused. Set it only when ' +
      'the user wants that file replaced.'
  );

/** Input of `list_api_keys`. */
export const ListApiKeysParametersSchema = z.object({ projectId: ProjectIdSchema });
export type ListApiKeysParameters = z.infer<typeof ListApiKeysParametersSchema>;

const getFields = { projectId: ProjectIdSchema, keyId: ApiKeyIdSchema };

/** Input of `get_api_key` on a server that runs on the user's machine. */
export const GetApiKeyParametersSchema = z.object({
  ...getFields,
  revealToken: RevealTokenSchema,
  tokenPath: TokenPathSchema.optional(),
  overwrite: OverwriteTokenFileSchema,
});
/** Input of `get_api_key` over HTTP: no revealToken, no tokenPath. */
export const GetApiKeyRemoteParametersSchema = z.object(getFields);
export type GetApiKeyParameters = z.infer<typeof GetApiKeyParametersSchema>;

const createFields = {
  projectId: ProjectIdSchema,
  name: ApiKeyNameSchema,
  expiresAt: ExpiresAtSchema.optional(),
};

/** Input of `create_api_key` on a server that runs on the user's machine. */
export const CreateApiKeyParametersSchema = z.object({
  ...createFields,
  revealToken: RevealTokenSchema,
  tokenPath: TokenPathSchema.optional(),
  overwrite: OverwriteTokenFileSchema,
});
/** Input of `create_api_key` over HTTP: no revealToken, no tokenPath. */
export const CreateApiKeyRemoteParametersSchema = z.object(createFields);
export type CreateApiKeyParameters = z.infer<typeof CreateApiKeyParametersSchema>;

/** Input of `rename_api_key`. */
export const RenameApiKeyParametersSchema = z.object({
  projectId: ProjectIdSchema,
  keyId: ApiKeyIdSchema,
  name: ApiKeyNameSchema,
});
export type RenameApiKeyParameters = z.infer<typeof RenameApiKeyParametersSchema>;
