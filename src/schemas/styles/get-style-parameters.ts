/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { StyleIdSchema } from './style-parameters.js';

/** Input of `get_style`. */
export const GetStyleParametersSchema = z.object({
  id: StyleIdSchema.describe('Style id (from list_styles) or template id (from list_templates).'),
  includeData: z
    .boolean()
    .default(true)
    .describe(
      'Include the full style JSON ("data", 170-190 KB). Set false to read only the metadata and the current ' +
        'version, for example before edit_style_details.'
    ),
});

export type GetStyleParameters = z.infer<typeof GetStyleParametersSchema>;
