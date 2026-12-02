/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { STYLE_DOCS } from '../../config/constants.js';

/** Every page get_style_reference serves: the built-in essentials first, then the website pages. */
export const STYLE_REFERENCE_PAGES = [STYLE_DOCS.ESSENTIALS, ...STYLE_DOCS.PAGES] as const;

/** Input of `get_style_reference`. */
export const GetStyleReferenceParametersSchema = z.object({
  page: z
    .enum(STYLE_REFERENCE_PAGES)
    .default(STYLE_DOCS.ESSENTIALS)
    .describe(
      '"style-essentials" (default, built in): what most edits need. "style-file-format": the full format page. ' +
        '"map-data-sources": which data a layer draws, by type and sourcedata_id, and the POI categories. ' +
        '"layer-types-reference": every layer type and its paint properties (long: pass section).'
    ),
  section: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Return only the sections whose heading contains this text (case-insensitive), for example "Colours", ' +
        '"Fonts" or "symbol". Without it the whole page is returned, or for a long page its outline.'
    ),
});

export type GetStyleReferenceParameters = z.infer<typeof GetStyleReferenceParametersSchema>;
