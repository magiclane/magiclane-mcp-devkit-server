/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import {
  StyleIdSchema,
  StyleNameSchema,
  StyleTagsSchema,
  StylePurposesSchema,
  StyleDescriptionSchema,
  StyleDocumentSchema,
} from '../../../src/schemas/styles/style-parameters.js';
import {
  CreateStyleParametersSchema,
  CreateStyleRemoteParametersSchema,
} from '../../../src/schemas/styles/create-style-parameters.js';
import {
  UpdateStyleParametersSchema,
  UpdateStyleRemoteParametersSchema,
} from '../../../src/schemas/styles/update-style-parameters.js';
import { EditStyleDetailsParametersSchema } from '../../../src/schemas/styles/edit-style-details-parameters.js';
import { ValidateStyleParametersSchema } from '../../../src/schemas/styles/validate-style-parameters.js';
import { ListStylesParametersSchema } from '../../../src/schemas/styles/list-styles-parameters.js';
import { DownloadStyleParametersSchema } from '../../../src/schemas/styles/download-style-parameters.js';
import { STYLE_ID, TEMPLATE_BASIC_1, MINIMAL_DOCUMENT, VERSION_1 } from '../../fixtures/styles.js';

describe('shared style schemas (write limits, client-side)', () => {
  it('requires a UUID id', () => {
    expect(StyleIdSchema.safeParse(STYLE_ID).success).toBe(true);
    expect(StyleIdSchema.safeParse('not-a-uuid').success).toBe(false);
  });

  it('name: 1–100 characters, trimmed, no control characters', () => {
    expect(StyleNameSchema.parse('  Night mode  ')).toBe('Night mode');
    expect(StyleNameSchema.safeParse('').success).toBe(false);
    expect(StyleNameSchema.safeParse('x'.repeat(101)).success).toBe(false);
    expect(StyleNameSchema.safeParse('x'.repeat(100)).success).toBe(true);
    expect(StyleNameSchema.safeParse('line\nbreak').success).toBe(false);
    expect(StyleNameSchema.safeParse('tab\there').success).toBe(false);
  });

  it('description: up to 1000 characters, line breaks allowed, "" allowed', () => {
    expect(StyleDescriptionSchema.safeParse('').success).toBe(true);
    expect(StyleDescriptionSchema.safeParse('a\nb').success).toBe(true);
    expect(StyleDescriptionSchema.safeParse('x'.repeat(1001)).success).toBe(false);
  });

  it('tags: ≤20, each 1–16 chars, no commas, de-duplicated', () => {
    expect(StyleTagsSchema.parse(['a', 'a', ' b '])).toEqual(['a', 'b']);
    expect(StyleTagsSchema.safeParse(['x'.repeat(17)]).success).toBe(false);
    expect(StyleTagsSchema.safeParse(['has,comma']).success).toBe(false);
    expect(StyleTagsSchema.safeParse(Array.from({ length: 21 }, (_, i) => `t${i}`)).success).toBe(false);
    expect(StyleTagsSchema.safeParse([]).success).toBe(true);
  });

  it('purposes: only the fixed set, de-duplicated', () => {
    expect(StylePurposesSchema.parse(['browse', 'browse', 'satellite'])).toEqual(['browse', 'satellite']);
    expect(StylePurposesSchema.safeParse(['testing']).success).toBe(false);
  });

  it('document: requires the three sections and passes unknown keys through', () => {
    expect(StyleDocumentSchema.safeParse(MINIMAL_DOCUMENT).success).toBe(true);
    expect(StyleDocumentSchema.safeParse({ sources_list: {} }).success).toBe(false);
    const parsed = StyleDocumentSchema.parse({ ...MINIMAL_DOCUMENT, metadata: { a: 1 }, extra: true });
    expect(parsed.metadata).toEqual({ a: 1 });
    expect((parsed as Record<string, unknown>).extra).toBe(true);
  });

  it('types the sections but keeps every field of a real style', () => {
    // A section of the wrong type is refused, with its path.
    const wrong = StyleDocumentSchema.safeParse({ ...MINIMAL_DOCUMENT, icons_section: [] });
    expect(wrong.success).toBe(false);
    expect(wrong.error?.issues[0].path).toEqual(['icons_section']);
    const font = StyleDocumentSchema.safeParse({ ...MINIMAL_DOCUMENT, fonts_section: { regular: 5 } });
    expect(font.error?.issues[0].path).toEqual(['fonts_section', 'regular']);
    const schemes = StyleDocumentSchema.safeParse({ ...MINIMAL_DOCUMENT, map_schemes_section: { map_schemes: {} } });
    expect(schemes.error?.issues[0].path).toEqual(['map_schemes_section', 'map_schemes']);

    // Nothing is stripped: unknown fields inside sections, schemes and icons come through unchanged.
    const doc = {
      ...MINIMAL_DOCUMENT,
      map_schemes_section: { COMMENT: 'c', map_schemes: [{ groups: [{ layers: [{ type: 'area' }] }] }], extra: 1 },
      icons_section: { icons: [{ id: 7, data: 'x' }] },
    };
    expect(StyleDocumentSchema.parse(doc)).toEqual(doc);
  });
});

describe('CreateStyleParametersSchema', () => {
  it('requires exactly one of templateId and data', () => {
    expect(CreateStyleParametersSchema.safeParse({ name: 'n', templateId: TEMPLATE_BASIC_1 }).success).toBe(true);
    expect(CreateStyleParametersSchema.safeParse({ name: 'n', data: MINIMAL_DOCUMENT }).success).toBe(true);
    expect(CreateStyleParametersSchema.safeParse({ name: 'n' }).success).toBe(false);
    expect(
      CreateStyleParametersSchema.safeParse({ name: 'n', templateId: TEMPLATE_BASIC_1, data: MINIMAL_DOCUMENT }).success
    ).toBe(false);
  });

  it('takes a file path as the third source, never together with another', () => {
    expect(CreateStyleParametersSchema.safeParse({ name: 'n', path: 'style.json' }).success).toBe(true);
    expect(
      CreateStyleParametersSchema.safeParse({ name: 'n', path: 'style.json', data: MINIMAL_DOCUMENT }).success
    ).toBe(false);
    expect(
      CreateStyleParametersSchema.safeParse({ name: 'n', path: 'style.json', templateId: TEMPLATE_BASIC_1 }).success
    ).toBe(false);
    expect(CreateStyleParametersSchema.safeParse({ name: 'n', path: '  ' }).success).toBe(false);
  });

  it('has no path over HTTP', () => {
    expect(CreateStyleRemoteParametersSchema.safeParse({ name: 'n', path: 'style.json' }).success).toBe(false);
    expect(CreateStyleRemoteParametersSchema.safeParse({ name: 'n', data: MINIMAL_DOCUMENT }).success).toBe(true);
    expect('path' in CreateStyleRemoteParametersSchema.shape).toBe(false);
  });
});

describe('UpdateStyleParametersSchema', () => {
  const base = { id: STYLE_ID, baseVersion: VERSION_1 };

  it('takes exactly one of data and path', () => {
    expect(UpdateStyleParametersSchema.safeParse({ ...base, data: MINIMAL_DOCUMENT }).success).toBe(true);
    expect(UpdateStyleParametersSchema.safeParse({ ...base, path: 'style.json' }).success).toBe(true);
    expect(UpdateStyleParametersSchema.safeParse(base).success).toBe(false);
    expect(UpdateStyleParametersSchema.safeParse({ ...base, data: MINIMAL_DOCUMENT, path: 'style.json' }).success).toBe(
      false
    );
  });

  it('has no path over HTTP, so data is required there', () => {
    expect(UpdateStyleRemoteParametersSchema.safeParse({ ...base, path: 'style.json' }).success).toBe(false);
    expect(UpdateStyleRemoteParametersSchema.safeParse({ ...base, data: MINIMAL_DOCUMENT }).success).toBe(true);
    expect('path' in UpdateStyleRemoteParametersSchema.shape).toBe(false);
  });
});

describe('EditStyleDetailsParametersSchema', () => {
  it('requires baseVersion and at least one field', () => {
    expect(
      EditStyleDetailsParametersSchema.safeParse({ id: STYLE_ID, baseVersion: VERSION_1, name: 'x' }).success
    ).toBe(true);
    expect(EditStyleDetailsParametersSchema.safeParse({ id: STYLE_ID, baseVersion: VERSION_1 }).success).toBe(false);
    expect(EditStyleDetailsParametersSchema.safeParse({ id: STYLE_ID, name: 'x' }).success).toBe(false);
    expect(
      EditStyleDetailsParametersSchema.safeParse({ id: STYLE_ID, baseVersion: VERSION_1, description: null }).success
    ).toBe(false);
  });
});

describe('ValidateStyleParametersSchema', () => {
  it('requires exactly one source', () => {
    expect(ValidateStyleParametersSchema.safeParse({ data: {} }).success).toBe(true);
    expect(ValidateStyleParametersSchema.safeParse({ path: 'a.json' }).success).toBe(true);
    expect(ValidateStyleParametersSchema.safeParse({ id: STYLE_ID }).success).toBe(true);
    expect(ValidateStyleParametersSchema.safeParse({}).success).toBe(false);
    expect(ValidateStyleParametersSchema.safeParse({ data: {}, id: STYLE_ID }).success).toBe(false);
    expect(ValidateStyleParametersSchema.parse({ data: {} }).maxProblems).toBe(50);
  });
});

describe('list and download schemas', () => {
  it('list defaults the limit and validates resolution', () => {
    expect(ListStylesParametersSchema.parse({}).limit).toBe(50);
    expect(ListStylesParametersSchema.safeParse({ resolution: 'medium' }).success).toBe(false);
    expect(ListStylesParametersSchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('download defaults to json', () => {
    expect(DownloadStyleParametersSchema.parse({ id: STYLE_ID }).format).toBe('json');
    expect(DownloadStyleParametersSchema.safeParse({ id: STYLE_ID, format: 'xml' }).success).toBe(false);
  });

  it('download writes only a file named for its format', () => {
    const accepts = (format: 'json' | 'proto' | undefined, path: string) =>
      DownloadStyleParametersSchema.safeParse({ id: STYLE_ID, format, path }).success;
    expect(accepts(undefined, 'night.json')).toBe(true);
    expect(accepts('json', '/tmp/Night.JSON')).toBe(true);
    expect(accepts('proto', 'C:\\styles\\night.style')).toBe(true);
    // The style's content is the model's to choose: no script, no shell start-up file.
    for (const [format, path] of [
      ['json', 'night.style'],
      ['proto', 'night.json'],
      ['json', 'run.sh'],
      ['json', 'start.bat'],
      ['json', '/home/u/.bashrc'],
      ['json', '.json'],
      ['json', 'night'],
      ['json', 'night.json.'],
    ] as const) {
      expect(accepts(format, path), path).toBe(false);
    }
    const refused = DownloadStyleParametersSchema.safeParse({ id: STYLE_ID, path: 'run.sh' });
    expect(refused.error?.issues[0]).toMatchObject({
      path: ['path'],
      message:
        'path must end in ".json" for format "json" and in ".style" for format "proto": download_style writes ' +
        'style files only.',
    });
  });
});
