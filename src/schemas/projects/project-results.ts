/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { NullableDateTimeSchema, resultObject } from '../styles/style-parameters.js';

/**
 * Output schemas of the project and API key tools: what a successful call returns as
 * `structuredContent` (and, serialized, as its text). Every object is open (see
 * {@link resultObject}): a project is returned as the portal sends it.
 */

export const ProjectResultSchema = resultObject({
  id: z.string().describe('Project id (UUID).'),
  name: z.string().describe('Project name.'),
  description: z.string().describe('Project description.'),
  origins: z.array(z.string()).describe("Web origins allowed to use the project's API keys."),
  allowEmptyOrigin: z.boolean().describe('Whether requests without an Origin header are allowed.'),
  hasOfflineMapsKey: z.boolean().describe('Whether an offline maps key is set; the key itself is never returned.'),
});

/** Result of list_projects. */
export const ListProjectsResultSchema = resultObject({
  total: z.number().int().describe('Number of projects listed.'),
  projects: z.array(ProjectResultSchema).describe('The active, visible projects.'),
  note: z.string().describe('Things to know about this result.'),
});

/** Result of create_project. */
export const CreateProjectResultSchema = resultObject({
  project: ProjectResultSchema.describe('The project as created.'),
  notes: z.array(z.string()).describe('Things to know about this result.'),
});

/** One API key in a result: masked unless the full key was asked for. */
export const ApiKeyResultSchema = resultObject({
  id: z.string().describe('API key id: the keyId of the other tools, not the key itself.'),
  name: z.string().describe('API key name.'),
  expiresAt: NullableDateTimeSchema.describe('Expiry, ISO date-time.'),
  expired: z.boolean().describe('Whether the expiry has passed.'),
  masked: z.string().describe('The last characters of the key.'),
  active: z.boolean().optional().describe('False for a disabled key (single key only).'),
  token: z.string().optional().describe('The full key: on the local server only, when the call asked to reveal it.'),
  tokenSavedTo: z.string().optional().describe('Absolute path the full key was written to: on the local server only.'),
});

/** Result of list_api_keys. */
export const ListApiKeysResultSchema = resultObject({
  projectId: z.string().describe('The project the keys belong to.'),
  active: z.array(ApiKeyResultSchema).describe('Keys that can be used.'),
  disabled: z.array(ApiKeyResultSchema).describe('Keys disabled in the developer portal.'),
  note: z.string().describe('Things to know about this result.'),
});

/** get_api_key and create_api_key: the key and what was done with its full value. */
export const ApiKeyWithNotesResultSchema = resultObject({
  key: ApiKeyResultSchema.describe('The API key, masked unless the full key was asked for.'),
  notes: z.array(z.string()).describe('Things to know about this result.'),
});
