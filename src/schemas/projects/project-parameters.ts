/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { PROJECT_LIMITS, STYLE_PATTERNS } from '../../config/constants.js';

/**
 * Input schemas of the project tools (External API v1, Projects).
 *
 * The write limits are the developer portal's rules; they are checked here so the model gets a
 * tool validation error instead of a round-trip. The origin syntax is left to the portal, which
 * names the offending entry in `details.field`.
 */

/** A project id. Not a UUID → no route matches and the portal answers a confusing `404 not_found`. */
export const ProjectIdSchema = z
  .guid('projectId must be a UUID (an id from list_projects or create_project)')
  .describe('Project id (UUID), from list_projects or create_project.');

/** `name` of a project: 6–64 characters, one line, unique in the account. */
export const ProjectNameSchema = z
  .string()
  .trim()
  .min(PROJECT_LIMITS.NAME.MIN, `a project name needs at least ${PROJECT_LIMITS.NAME.MIN} characters`)
  .max(PROJECT_LIMITS.NAME.MAX, `a project name can be at most ${PROJECT_LIMITS.NAME.MAX} characters`)
  .regex(
    STYLE_PATTERNS.NO_CONTROL_CHARS,
    'a project name must not contain line breaks, tabs or other control characters'
  )
  .describe(
    `Project name, ${PROJECT_LIMITS.NAME.MIN}–${PROJECT_LIMITS.NAME.MAX} characters, no line breaks or tabs; ` +
      'unique in the account.'
  );

/** `description` of a project: up to 1000 characters. */
export const ProjectDescriptionSchema = z
  .string()
  .max(PROJECT_LIMITS.DESCRIPTION.MAX, `description can be at most ${PROJECT_LIMITS.DESCRIPTION.MAX} characters`)
  .describe(`Description, up to ${PROJECT_LIMITS.DESCRIPTION.MAX} characters. "" clears it.`);

/** How an origin is written, for the descriptions of `origins`. */
const ORIGIN_FORMAT =
  'Each entry is either http:// or https:// + host + optional :port + optional trailing / (no path, query or ' +
  'credentials; IPv6 in brackets, international names in xn-- form), or a wildcard like "*.example.com". Up to ' +
  `${PROJECT_LIMITS.ORIGINS.MAX_ITEMS}; no duplicates (case and default ports are ignored when comparing).`;

/** `origins`: the web origins allowed to use the project's API keys. */
export const ProjectOriginsSchema = z
  .array(z.string().trim().min(1, 'an origin must not be empty').regex(/^\S+$/, 'an origin must not contain spaces'))
  .max(PROJECT_LIMITS.ORIGINS.MAX_ITEMS, `a project can have at most ${PROJECT_LIMITS.ORIGINS.MAX_ITEMS} origins`)
  .describe(
    `Web origins allowed to use the project's API keys; replaces the whole list, [] clears it. ${ORIGIN_FORMAT}`
  );

/** `allowEmptyOrigin`: accept requests without an Origin header. */
export const AllowEmptyOriginSchema = z
  .boolean()
  .describe('Allow requests without an Origin header (native apps, servers). The portal default is true.');

/** `offlineMapsKey`: write-only; results show only `hasOfflineMapsKey`. */
export const OfflineMapsKeySchema = z
  .string()
  .min(1, 'offlineMapsKey must not be empty')
  .regex(STYLE_PATTERNS.OFFLINE_MAPS_KEY, 'offlineMapsKey may contain only letters, digits and -._~')
  .describe(
    'Offline maps key: letters, digits and -._~ only. Only for accounts with offline maps. Write-only: it is ' +
      'never returned, only hasOfflineMapsKey.'
  );

/** Input of `list_projects` (none). */
export const ListProjectsParametersSchema = z.object({});

/** Input of `get_project`. */
export const GetProjectParametersSchema = z.object({ projectId: ProjectIdSchema });
export type GetProjectParameters = z.infer<typeof GetProjectParametersSchema>;

/** Input of `create_project`. */
export const CreateProjectParametersSchema = z.object({
  name: ProjectNameSchema,
  description: ProjectDescriptionSchema.optional().describe(
    `Description, up to ${PROJECT_LIMITS.DESCRIPTION.MAX} characters.`
  ),
  origins: ProjectOriginsSchema.optional().describe(
    `Web origins allowed to use the project's API keys. ${ORIGIN_FORMAT}`
  ),
  allowEmptyOrigin: AllowEmptyOriginSchema.optional(),
  offlineMapsKey: OfflineMapsKeySchema.optional(),
});
export type CreateProjectParameters = z.infer<typeof CreateProjectParametersSchema>;

/** The project fields a PATCH can change. */
export const EDITABLE_PROJECT_FIELDS = [
  'name',
  'description',
  'origins',
  'allowEmptyOrigin',
  'offlineMapsKey',
] as const;

/** Input of `update_project`: at least one field. */
export const UpdateProjectParametersSchema = z
  .object({
    projectId: ProjectIdSchema,
    name: ProjectNameSchema.optional(),
    description: ProjectDescriptionSchema.optional(),
    origins: ProjectOriginsSchema.optional(),
    allowEmptyOrigin: AllowEmptyOriginSchema.optional(),
    offlineMapsKey: OfflineMapsKeySchema.optional(),
  })
  .refine((v) => EDITABLE_PROJECT_FIELDS.some((f) => v[f] !== undefined), {
    message: 'Send at least one of name, description, origins, allowEmptyOrigin and offlineMapsKey.',
    path: ['name'],
  });
export type UpdateProjectParameters = z.infer<typeof UpdateProjectParametersSchema>;
