/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { BaseVersionSchema, StyleDocumentSchema, StyleFilePathSchema, StyleIdSchema } from './style-parameters.js';

const fields = {
  id: StyleIdSchema.describe('Id of one of your styles (UUID); a template cannot be changed.'),
  baseVersion: BaseVersionSchema,
  validateOffline: z
    .boolean()
    .default(true)
    .describe(
      'Validate the document against the bundled engine style schema before sending (default true). The portal ' +
        'reports only the first schema problem; the offline check reports all of them with paths and saves a ' +
        'round-trip.'
    ),
};

const data = StyleDocumentSchema.describe(
  'The complete new style JSON. Replaces the whole content; partial documents are not merged.'
);

/**
 * Input of `update_style` (PUT: replaces the whole style content) on a server that runs on the
 * user's machine: the document comes inline as `data` or from a file as `path`, exactly one.
 */
export const UpdateStyleParametersSchema = z
  .object({
    ...fields,
    data: data.optional(),
    path: StyleFilePathSchema.optional(),
  })
  .refine((v) => (v.data !== undefined) !== (v.path !== undefined), {
    message: 'Send exactly one of data and path.',
    path: ['data'],
  });

/** Input of `update_style` over HTTP, where a path would name a file on the server: `data` only. */
export const UpdateStyleRemoteParametersSchema = z.object({ ...fields, data });

export type UpdateStyleParameters = z.infer<typeof UpdateStyleParametersSchema>;
