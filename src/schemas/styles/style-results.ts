/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { NullableDateTimeSchema, nullableString, openObject, resultObject } from './style-parameters.js';

/**
 * Output schemas of the style tools: what a successful call returns as `structuredContent`
 * (and, serialized, as its text). Every object is open (see {@link resultObject}).
 */

const nullableIsoDate = NullableDateTimeSchema;

/** What to fix in a style, each with its fix. */
const STYLE_WARNINGS = z
  .array(
    resultObject({
      kind: z
        .string()
        .describe('What is wrong, e.g. "empty-filter", "layer-id-order", "unknown-group", "unknown-icon".'),
      path: z.string().describe('JSON Pointer of the layer, or of the group or image the warning is about.'),
      // The descriptions sit on the number and the string themselves, so that Zod advertises
      // `anyOf` and not the type array ["number", "null"] (see nullableString).
      layerId: z
        .number()
        .describe("The layer's id; null when the layer has none, or the warning is not about a layer.")
        .nullable(),
      layerName: nullableString("The layer's COMMENT, its name in Studio; null when it has none."),
      message: z.string().describe('What is wrong and what to change.'),
      askUser: z
        .boolean()
        .describe(
          'True when every fix changes the map: ask the user what to do. False with no "fix": make the change ' +
            'the message names.'
        ),
      fix: z
        .array(
          resultObject({
            op: z.enum(['test', 'remove']).describe('JSON Patch operation.'),
            path: z.string().describe('JSON Pointer of the value.'),
            value: openObject({}).optional().describe('For "test": the value that must still be there.'),
          })
        )
        .optional()
        .describe(
          'A JSON Patch (RFC 6902) that fixes it without changing the map. Apply it whole: its "test" makes it ' +
            'fail if the layers moved since the check; then validate again. Absent when askUser, and when the ' +
            'change is one the message names.'
        ),
    })
  )
  .describe(
    'What to fix in the style. Fix them before saving (or save again), also when they came from a template: ' +
      'apply each "fix", ask the user where askUser is true, make the change the message names where there is ' +
      'neither, and tell the user what you fixed. If one cannot be fixed, or the user keeps it, say so and leave ' +
      'it: warnings never block a save. Only the checks this server makes: an empty list does not mean Studio ' +
      'shows no warning.'
  );

const WARNINGS_TRUNCATED = z
  .number()
  .int()
  .describe('warnings counted but not listed: validate again after fixing the listed ones.');

/** The fields of a style summary, shared by the results that describe a style. */
const STYLE_SUMMARY_SHAPE = {
  id: z.string().describe('Style id (UUID).'),
  name: z.string().describe('Style name.'),
  description: z.string().describe('Style description.'),
  resolution: nullableString('"high_res" or "low_res"; null when the portal reports none.'),
  tags: z.array(z.string()).describe('Free-text tags.'),
  purposes: z.array(z.string()).describe('What the style is meant for, such as "browse".'),
  updated: nullableIsoDate.describe('Last save, ISO date-time.'),
  published: z.string().describe('When the style was last published, or that it never was.'),
  version: nullableString(
    'Opaque version: pass it unchanged as baseVersion to the next write. Null when the portal reports none.'
  ),
  isTemplate: z.boolean().describe('True for a shared template, which cannot be changed.'),
};

/** A style without its JSON, as list_styles and create_style return it. */
export const StyleSummaryResultSchema = resultObject(STYLE_SUMMARY_SHAPE).describe('A style, without its JSON.');

/** `edit_style_details`: the style as saved, and a note when the save was confirmed by reading it back. */
export const EditStyleDetailsResultSchema = resultObject({
  ...STYLE_SUMMARY_SHAPE,
  note: z
    .string()
    .optional()
    .describe(
      "Present when the save's outcome was unclear (its answer was lost, or it was sent twice) and reading the " +
        'style back confirmed the change.'
    ),
}).describe('The style as saved, without its JSON.');

/** Result of list_styles. */
export const ListStylesResultSchema = resultObject({
  total: z.number().int().describe('Styles that match, before the limit.'),
  returned: z.number().int().describe('Styles in this result.'),
  styles: z.array(StyleSummaryResultSchema).describe('The styles, newest first.'),
});

/** Result of list_templates. */
export const ListTemplatesResultSchema = resultObject({
  groups: z.number().int().describe('Number of template groups.'),
  templates: z
    .array(
      resultObject({
        id: z.string().describe('Use as templateId in create_style, or as id in get_style / download_style.'),
        group: z.string().describe('Template group, such as "Basic 1".'),
        variation: z.string().describe('Variation of the group, such as "Modern".'),
        description: z.string().describe('What the variation looks like.'),
        isBase: z.boolean().describe("True for the group's Base variation."),
      })
    )
    .describe('One row per template variation.'),
  note: z.string().describe('Things to know about this result.'),
});

/** Any style JSON document, as the portal stores it. */
const StyleDataSchema = openObject({}).describe('The style JSON document.');

/** Result of get_style. */
export const GetStyleResultSchema = resultObject({
  ...STYLE_SUMMARY_SHAPE,
  sections: z.array(z.string()).optional().describe('Top-level sections of the style JSON.'),
  dataFormat: z.string().optional().describe('What to know before editing data.'),
  data: StyleDataSchema.optional(),
});

/** Result of download_style. */
export const DownloadStyleResultSchema = resultObject({
  id: z.string().describe('Style id.'),
  format: z.enum(['json', 'proto']).describe('"json": the style JSON; "proto": the .style file.'),
  bytes: z.number().int().describe('Size of the download.'),
  contentType: z.string().describe('Content type the portal sent.'),
  filename: z.string().optional().describe('File name the portal suggested.'),
  path: z.string().optional().describe('Absolute path the download was written to: on the local server only.'),
  data: StyleDataSchema.optional().describe('The style JSON, for a json download without a path.'),
  base64: z.string().optional().describe('The .style file, base64-encoded, for a small proto download without a path.'),
  note: z.string().describe('Things to know about this result.'),
});

/** Result of create_style. */
export const CreateStyleResultSchema = resultObject({
  style: StyleSummaryResultSchema,
  detailsApplied: z.boolean().describe('Whether description, tags and purposes were saved too.'),
  notes: z.array(z.string()).describe('Things to know about this result.'),
  takenFromList: z
    .literal(true)
    .optional()
    .describe(
      'The answer to the create request was lost, and this style, which has the name and was not in the list ' +
        'before the request, was taken as the new one. Check it with get_style before writing to it.'
    ),
  from: z.string().optional().describe('The style file the JSON was read from: on the local server only.'),
  warnings: STYLE_WARNINGS.optional(),
  warningsTruncated: WARNINGS_TRUNCATED.optional(),
});

/** Result of update_style. */
export const UpdateStyleResultSchema = resultObject({
  id: z.string().describe('Style id.'),
  version: z.string().describe('The new version: pass it as baseVersion to the next write.'),
  updated: nullableIsoDate.describe('When it was saved, ISO date-time.'),
  saved: z.literal(true).describe('The content was saved.'),
  note: z.string().describe('Things to know about this result.'),
  from: z.string().optional().describe('The style file the JSON was read from: on the local server only.'),
  warnings: STYLE_WARNINGS.optional(),
  warningsTruncated: WARNINGS_TRUNCATED.optional(),
});

/** Result of validate_style. */
export const ValidateStyleResultSchema = resultObject({
  valid: z.boolean().describe('True when the document has no schema problem; warnings do not count.'),
  schemaId: z.string().describe('The $id of the schema the document was checked against.'),
  problems: z
    .array(
      resultObject({
        path: z.string().describe('JSON Pointer of the failing value; "" is the document.'),
        keyword: z.string().describe('The schema rule that failed, such as "required" or "type".'),
        message: z.string().describe('What is wrong.'),
        params: openObject({}).optional().describe("The schema's parameters for the failing rule."),
      })
    )
    .describe('Schema problems, at most maxProblems; empty when valid.'),
  truncated: z.number().int().describe('Problems counted but not listed.'),
  notes: z.array(z.string()).describe('Things to know that need no change.'),
  warnings: STYLE_WARNINGS,
  warningsTruncated: WARNINGS_TRUNCATED,
  checksNotInSchema: z
    .array(z.string())
    .describe(
      'Every rule the schema cannot express. This server checks the ones about layer ids, groups, icon names, ' +
        'image ids, zoom ranges and the satellite source, and reports them in warnings. It does not check that ' +
        'the background layer comes last, that image and font data are real files, or the image sizes (Studio ' +
        'or the map checks the last two).'
    ),
  source: resultObject({
    kind: z.enum(['data', 'path', 'id']).describe('Which input the document came from.'),
    ref: z.string().optional().describe('The file path or style id that was validated.'),
  }).describe('What was validated.'),
});

/** Result of get_style_reference. */
export const StyleReferenceResultSchema = resultObject({
  page: z.string().describe('The page that was read.'),
  section: z.string().optional().describe('The heading text the page was narrowed to.'),
  outline: z.boolean().describe('True when the page was too long and only its outline is returned.'),
  markdown: z.string().describe('The page, a section of it, or its outline.'),
});
