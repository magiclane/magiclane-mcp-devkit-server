/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import {
  BaseVersionSchema,
  StyleDescriptionSchema,
  StyleIdSchema,
  StyleNameSchema,
  StylePurposesSchema,
  StyleTagsSchema,
} from './style-parameters.js';

/** The four editable detail fields. */
export const EDITABLE_DETAIL_FIELDS = ['name', 'description', 'tags', 'purposes'] as const;

/** Input of `edit_style_details` (PATCH). At least one of the four fields. */
export const EditStyleDetailsParametersSchema = z
  .object({
    id: StyleIdSchema.describe('Id of one of your styles (UUID); a template cannot be changed.'),
    baseVersion: BaseVersionSchema,
    name: StyleNameSchema.optional(),
    description: StyleDescriptionSchema.optional(),
    tags: StyleTagsSchema.optional(),
    purposes: StylePurposesSchema.optional(),
  })
  .refine((v) => EDITABLE_DETAIL_FIELDS.some((f) => v[f] !== undefined), {
    message: 'Send at least one of name, description, tags and purposes.',
    path: ['name'],
  });

export type EditStyleDetailsParameters = z.infer<typeof EditStyleDetailsParametersSchema>;
