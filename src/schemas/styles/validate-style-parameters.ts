/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { HOME_SHORTHAND_NOTE, RELATIVE_PATH_BASE } from '../../config/constants.js';
import { openObject, StyleIdSchema } from './style-parameters.js';

// Any object: validate_style must accept invalid documents to report their problems.
const data = openObject({}).optional().describe('The style JSON document to validate.');
const path = z
  .string()
  .min(1)
  .optional()
  .describe(
    'Path of a .json style file to read and validate. Prefer an absolute path: a relative one is taken from ' +
      `${RELATIVE_PATH_BASE}. ${HOME_SHORTHAND_NOTE}`
  );
const id = StyleIdSchema.optional().describe('Id of a style or template to fetch from the portal and validate.');
const maxProblems = z
  .number()
  .int()
  .min(1)
  .max(500)
  .default(50)
  .describe('Maximum number of problems to report (default 50).');

/**
 * Input of `validate_style` on a server that runs on the user's machine. Exactly one source:
 * the document itself, a file path, or the id of a style to fetch and check.
 */
export const ValidateStyleParametersSchema = z
  .object({ data, path, id, maxProblems })
  .refine((v) => [v.data, v.path, v.id].filter((x) => x !== undefined).length === 1, {
    message: 'Send exactly one of data, path and id.',
    path: ['data'],
  });

/** Input of `validate_style` over HTTP, where a path would name a file on the server: `data` or `id`. */
export const ValidateStyleRemoteParametersSchema = z
  .object({ data, id, maxProblems })
  .refine((v) => (v.data !== undefined) !== (v.id !== undefined), {
    message: 'Send exactly one of data and id.',
    path: ['data'],
  });

export type ValidateStyleParameters = z.infer<typeof ValidateStyleParametersSchema>;
