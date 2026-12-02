/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { STYLE_LIMITS } from '../../config/constants.js';
import {
  StyleDescriptionSchema,
  StyleDocumentSchema,
  StyleFilePathSchema,
  StyleIdSchema,
  StyleNameSchema,
  StylePurposesSchema,
  StyleTagsSchema,
} from './style-parameters.js';

const fields = {
  name: StyleNameSchema,
  templateId: StyleIdSchema.optional().describe(
    'Template variation id from list_templates to copy the content from. Must be a template, not one of your ' +
      'styles (to duplicate a style, get_style it and pass its data here instead).'
  ),
  data: StyleDocumentSchema.optional().describe('Full style JSON to create the style from.'),
  description: StyleDescriptionSchema.optional().describe(
    `Description, up to ${STYLE_LIMITS.DESCRIPTION.MAX} characters; set with a second write after creation.`
  ),
  tags: StyleTagsSchema.optional().describe(
    `Tags: up to ${STYLE_LIMITS.TAGS.MAX_ITEMS}, each ${STYLE_LIMITS.TAGS.ITEM_MIN}–${STYLE_LIMITS.TAGS.ITEM_MAX} ` +
      'characters, no commas; set with a second write after creation.'
  ),
  purposes: StylePurposesSchema.optional().describe(
    `Purposes, any of ${STYLE_LIMITS.PURPOSES.join(', ')}; set with a second write after creation.`
  ),
};

/**
 * Input of `create_style` on a server that runs on the user's machine: the content comes from
 * `templateId`, inline `data` or a file `path`, exactly one. The portal ignores description,
 * tags and purposes on POST, so when the model gives them the tool follows with a PATCH.
 */
export const CreateStyleParametersSchema = z
  .object({ ...fields, path: StyleFilePathSchema.optional() })
  .refine((v) => [v.templateId, v.data, v.path].filter((x) => x !== undefined).length === 1, {
    message: 'Send exactly one of templateId, data and path.',
    path: ['templateId'],
  });

/** Input of `create_style` over HTTP, where a path would name a file on the server: no `path`. */
export const CreateStyleRemoteParametersSchema = z
  .object(fields)
  .refine((v) => (v.templateId !== undefined) !== (v.data !== undefined), {
    message: 'Send exactly one of templateId and data.',
    path: ['templateId'],
  });

export type CreateStyleParameters = z.infer<typeof CreateStyleParametersSchema>;
