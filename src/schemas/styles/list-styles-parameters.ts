/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { LIST_DEFAULTS } from '../../config/constants.js';
import { ResolutionSchema } from './style-parameters.js';

/**
 * Input of `list_styles`.
 *
 * `resolution` filters server-side; `limit` and `nameContains` are applied by the
 * tool because the portal returns every style in one response without paging.
 */
export const ListStylesParametersSchema = z.object({
  resolution: ResolutionSchema.optional().describe('Only styles with this resolution ("high_res" or "low_res").'),
  nameContains: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Case-insensitive substring filter on the style name, applied client-side.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIST_DEFAULTS.MAX_LIMIT)
    .default(LIST_DEFAULTS.LIMIT)
    .describe(
      `Maximum number of styles to return, newest first (default ${LIST_DEFAULTS.LIMIT}, max ${LIST_DEFAULTS.MAX_LIMIT}).`
    ),
});

export type ListStylesParameters = z.infer<typeof ListStylesParametersSchema>;

/** Input of `list_templates` (none). */
export const ListTemplatesParametersSchema = z.object({});

export type ListTemplatesParameters = z.infer<typeof ListTemplatesParametersSchema>;
