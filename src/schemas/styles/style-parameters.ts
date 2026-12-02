/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { HOME_SHORTHAND_NOTE, RELATIVE_PATH_BASE, STYLE_LIMITS, STYLE_PATTERNS } from '../../config/constants.js';

/**
 * Building blocks shared by the style tools' input schemas.
 *
 * The write limits are the developer portal's rules. They are checked here so the model gets
 * a tool validation error instead of a round-trip to the portal.
 */

/** A style or template id. Not a UUID → the portal answers a confusing `404 not_found`. */
export const StyleIdSchema = z
  .guid('id must be a UUID (a style id from list_styles / get_style, or a template id from list_templates)')
  .describe('Style or template id (UUID).');

/** A style resolution. */
export const ResolutionSchema = z.enum(STYLE_LIMITS.RESOLUTIONS).describe('Style resolution: "high_res" or "low_res".');

/** One purpose of a style. */
export const PurposeSchema = z
  .enum(STYLE_LIMITS.PURPOSES)
  .describe(`One of the fixed purposes: ${STYLE_LIMITS.PURPOSES.join(', ')}.`);

/** Opaque version string; sent back unchanged as `baseVersion`. */
export const BaseVersionSchema = z
  .string()
  .min(1, 'baseVersion is required: pass the "version" returned by get_style, list_styles or the previous write')
  .describe(
    'The "version" string of the style as last read (from get_style, list_styles, create_style or a previous ' +
      'write), unchanged. Opaque: never parse or edit it. If the style was saved since (for example in Studio) the ' +
      'write is refused with a conflict and nothing changes.'
  );

/** `name` of a style: 1–100 characters, one line. */
export const StyleNameSchema = z
  .string()
  .trim()
  .min(STYLE_LIMITS.NAME.MIN, 'name must not be empty')
  .max(STYLE_LIMITS.NAME.MAX, `name can be at most ${STYLE_LIMITS.NAME.MAX} characters`)
  .regex(STYLE_PATTERNS.NO_CONTROL_CHARS, 'name must not contain line breaks, tabs or other control characters')
  .describe(`Style name, ${STYLE_LIMITS.NAME.MIN}–${STYLE_LIMITS.NAME.MAX} characters, no line breaks or tabs.`);

/** `description` of a style: up to 1000 characters. */
export const StyleDescriptionSchema = z
  .string()
  .max(STYLE_LIMITS.DESCRIPTION.MAX, `description can be at most ${STYLE_LIMITS.DESCRIPTION.MAX} characters`)
  .describe(`Description, up to ${STYLE_LIMITS.DESCRIPTION.MAX} characters, line breaks allowed. "" clears it.`);

/** `tags` of a style: up to 20, each 1–16 characters, no commas; duplicates removed. */
export const StyleTagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(STYLE_LIMITS.TAGS.ITEM_MIN, 'a tag must not be empty')
      .max(STYLE_LIMITS.TAGS.ITEM_MAX, `a tag can be at most ${STYLE_LIMITS.TAGS.ITEM_MAX} characters`)
      .regex(STYLE_PATTERNS.NO_COMMA_OR_CONTROL, 'a tag must not contain commas or control characters')
  )
  .max(STYLE_LIMITS.TAGS.MAX_ITEMS, `a style can have at most ${STYLE_LIMITS.TAGS.MAX_ITEMS} tags`)
  .transform((tags) => Array.from(new Set(tags)))
  .describe(
    `Free-text tags. Replaces the whole list; [] clears it. Up to ${STYLE_LIMITS.TAGS.MAX_ITEMS}, each ` +
      `${STYLE_LIMITS.TAGS.ITEM_MIN}–${STYLE_LIMITS.TAGS.ITEM_MAX} characters, no commas; duplicates are removed.`
  );

/** `purposes` of a style; duplicates removed. */
export const StylePurposesSchema = z
  .array(PurposeSchema)
  .transform((p) => Array.from(new Set(p)))
  .describe(
    `Purposes the style is meant for. Replaces the whole list; [] clears it. Only these values: ` +
      `${STYLE_LIMITS.PURPOSES.join(', ')}; duplicates are removed.`
  );

/**
 * An object that keeps every field it is given, declared as such in the advertised JSON
 * Schema: `additionalProperties: true`. A plain `z.looseObject` advertises `{}`, which some
 * MCP clients refuse or mishandle as a schema that constrains nothing.
 */
export function openObject<T extends z.ZodRawShape>(shape: T): z.ZodObject<T, z.core.$loose> {
  return z.looseObject(shape).meta({ additionalProperties: true });
}

/**
 * An object in a tool result: the fields it always or may carry, advertised with
 * `additionalProperties: true` so that a field the portal adds later does not make a client
 * reject the result. Parsing ignores unknown fields instead of failing. Unlike
 * {@link openObject}, its type has no index signature, so the services' result interfaces
 * check against it.
 */
export function resultObject<T extends z.ZodRawShape>(shape: T): z.ZodObject<T> {
  return z.object(shape).meta({ additionalProperties: true });
}

/**
 * An ISO date-time in a tool result, or null when there is none. The `format` makes Zod
 * advertise `anyOf: [{ type: string, format: date-time }, { type: null }]` instead of the type
 * array `["string", "null"]`, which clients that map schemas onto a single-type dialect
 * (such as Gemini function declarations) refuse.
 */
export const NullableDateTimeSchema = z.string().meta({ format: 'date-time' }).nullable();

/**
 * A string in a tool result, or null when the portal reports none. The description sits on the
 * string itself for the same reason as the `format` above: Zod then advertises `anyOf` instead
 * of the type array.
 */
export function nullableString(description: string): z.ZodNullable<z.ZodString> {
  return z.string().describe(description).nullable();
}

/** A free-text `COMMENT` field, as Studio writes at the top of a section. */
const SectionComment = z.string().optional().describe('Free text; Studio writes a short note here.');

/**
 * The sections of a style JSON, typed to the top two levels of the engine style schema
 * (`src/resources/engine-style.schema.json`): every section is an object and its known
 * fields have their types. Deeper structures (a source, a scheme with its layers, an icon)
 * are objects whose fields are checked by the full schema, not here, so that a document
 * with a mistake inside reaches validate_style or the pre-save validation and gets the full
 * report with JSON paths instead of a short input error. Fields are optional here for the
 * same reason; the engine schema says which are required.
 */
export const SourcesListSchema = openObject({
  sources: z
    .array(openObject({}).describe('A declared source: an external tile service.'))
    .optional()
    .describe('Declared sources; usually empty, since built-in sources need no declaration.'),
}).describe('sources_list: the declared sources.');

/** `map_schemes_section`: the map scheme with its groups and layers. */
export const MapSchemesSectionSchema = openObject({
  COMMENT: SectionComment,
  map_schemes: z
    .array(openObject({}).describe('A map scheme: its groups and layers.'))
    .optional()
    .describe('Exactly one map scheme.'),
  slippytiles: z.number().int().min(0).optional().describe('Slippy tile setting (not written by Studio).'),
}).describe('map_schemes_section: the map scheme with its layers.');

/** `icons_section`: the images of the style. */
export const IconsSectionSchema = openObject({
  COMMENT: SectionComment,
  icons: z
    .array(openObject({}).describe('An image the style carries, referred to by id from layers.'))
    .optional()
    .describe('The images of the style.'),
}).describe('icons_section: the images the style carries.');

/** `fonts_section`: the fonts of the style, as data URIs. */
export const FontsSectionSchema = openObject({
  COMMENT: SectionComment,
  regular: z.string().optional().describe('Regular face: a TTF or OTF file as a data URI.'),
  bold: z.string().optional().describe('Bold face: a TTF or OTF file as a data URI.'),
  italic: z.string().optional().describe('Italic face: a TTF or OTF file as a data URI.'),
}).describe("fonts_section: the style's own font, up to three faces. Keep it as it is or leave it out.");

/** `map_schemes_list_section`: the names of the available map schemes. */
export const MapSchemesListSectionSchema = openObject({
  available_map_schemes: z
    .array(
      openObject({
        name: z.string().optional().describe('The map scheme\'s name, such as "default-day".'),
        translations: z
          .array(
            openObject({
              language_code: z.string().optional().describe('The language, as a code such as "eng".'),
              name: z.string().optional().describe("The map scheme's name in that language."),
            })
          )
          .optional()
          .describe("The map scheme's name in other languages."),
      })
    )
    .optional()
    .describe("The style's map schemes by name. Studio does not write it: keep it as it is."),
}).describe('map_schemes_list_section: names of the available map schemes (not written by Studio).');

/** `metadata`: Studio's own settings. */
export const StyleMetadataSchema = openObject({}).describe(
  'metadata: written by Studio (its shared colours and settings); not in the published schema.'
);

/**
 * The full style JSON. The three required top-level sections must be present (that is
 * what the server's `invalid_style` reports first) and every section has its type; the
 * full engine schema is applied by validate_style and, optionally, before a save.
 */
export const StyleDocumentSchema = openObject({
  sources_list: SourcesListSchema,
  map_schemes_section: MapSchemesSectionSchema,
  icons_section: IconsSectionSchema,
  fonts_section: FontsSectionSchema.optional(),
  map_schemes_list_section: MapSchemesListSectionSchema.optional(),
  metadata: StyleMetadataSchema.optional(),
}).describe(
  'The complete Magic Lane style JSON (the "data" of get_style). Required sections: sources_list, ' +
    'map_schemes_section, icons_section; optional: fonts_section, map_schemes_list_section, metadata. ' +
    'Reference: https://developer.magiclane.com/docs/guides/map-studio/reference/style-file-format/'
);

export type StyleDocumentInput = z.infer<typeof StyleDocumentSchema>;

/**
 * A style JSON file on the machine the server runs on, used instead of an inline document.
 * Offered only by the local (stdio) server; over HTTP the path would name a file on the server.
 */
export const StyleFilePathSchema = z
  .string()
  .trim()
  .min(1)
  .describe(
    'Path of a style JSON file on this computer, used instead of data, for example a file written by ' +
      `download_style and then edited. Prefer an absolute path: a relative one is taken from ${RELATIVE_PATH_BASE}, ` +
      `which may not be yours. ${HOME_SHORTHAND_NOTE}`
  );
