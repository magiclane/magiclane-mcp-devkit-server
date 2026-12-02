/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { STYLE_ESSENTIALS } from '../../src/resources/style-essentials.js';
import { STYLE_REFERENCE_PAGES } from '../../src/schemas/styles/get-style-reference-parameters.js';
import { ESSENTIALS_FACTS, squash } from '../fixtures/style-essentials-facts.js';

const abgr = (hex: string, a = 255): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
};

describe('style editing essentials', () => {
  it('stays short enough to read before every edit', () => {
    expect(STYLE_ESSENTIALS.length).toBeLessThan(8000);
    expect(STYLE_ESSENTIALS.startsWith('# Style editing essentials\n')).toBe(true);
  });

  it('gives colour examples that match the ABGR formula', () => {
    const rows = [...STYLE_ESSENTIALS.matchAll(/`(#[0-9a-f]{6})`[^|]*\| (\d+) \|/g)];
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const [line, hex, value] of rows) {
      const alpha = line.includes('a = 128') ? 128 : 255;
      expect(Number(value), line).toBe(abgr(hex, alpha));
    }
  });

  it('names only pages that get_style_reference serves', () => {
    const named = [...STYLE_ESSENTIALS.matchAll(/page "([a-z-]+)"/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    for (const page of named) expect(STYLE_REFERENCE_PAGES).toContain(page);
  });

  // The website still lists SVG; styles take PNG and JPEG only.
  it('allows PNG and JPEG images, not SVG', () => {
    expect(STYLE_ESSENTIALS).toContain('PNG or JPEG, not SVG');
    expect(STYLE_ESSENTIALS.match(/SVG/g)).toHaveLength(1);
  });

  it('keeps every code block closed', () => {
    expect(STYLE_ESSENTIALS.match(/^```/gm)!.length % 2).toBe(0);
  });

  // The live half of this check, against the website, is in api-integration.test.ts.
  it.each(ESSENTIALS_FACTS.map((f) => [f.essentials]))('states: %s', (fact) => {
    expect(squash(STYLE_ESSENTIALS)).toContain(squash(fact));
  });
});
