/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { SERVER_INSTRUCTIONS, styleDataNote } from '../../src/config/instructions.js';

describe('server instructions', () => {
  it('point to the essentials first, then the full pages', () => {
    expect(SERVER_INSTRUCTIONS).toContain('read the style editing essentials: get_style_reference with no arguments');
    expect(SERVER_INSTRUCTIONS).toContain('resource magiclane://docs/style-essentials');
    expect(SERVER_INSTRUCTIONS).toContain('"style-file-format", "map-data-sources" and "layer-types-reference"');
    expect(SERVER_INSTRUCTIONS).toContain('read_doc /docs/guides/map-studio/reference/style-file-format.md');
  });

  it('list the format traps inline', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/ABGR integers/);
    expect(SERVER_INSTRUCTIONS).toContain('4294957738');
    expect(SERVER_INSTRUCTIONS).toMatch(/first layer draws on top/);
    expect(SERVER_INSTRUCTIONS).toMatch(/background layer, always last, carries the sea colour/);
    expect(SERVER_INSTRUCTIONS).toMatch(/type plus sourcedata_id/);
    expect(SERVER_INSTRUCTIONS).toMatch(/POI icons come from metaCategoryID/);
    expect(SERVER_INSTRUCTIONS).toMatch(/real TTF or OTF/);
    expect(SERVER_INSTRUCTIONS).toMatch(/metadata/);
  });

  it('do not carry the page itself', () => {
    // The format page is about 34,000 characters; the instructions only point to it.
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(3300);
  });

  it('give an example colour that matches the formula', () => {
    // #aadaff: r 0xaa, g 0xda, b 0xff, opaque.
    const abgr = ((0xff << 24) | (0xff << 16) | (0xda << 8) | 0xaa) >>> 0;
    expect(SERVER_INSTRUCTIONS).toContain(String(abgr));
    expect(styleDataNote(false)).toContain(String(abgr));
  });
});
