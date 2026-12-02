/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { listTemplates } from '../../src/services/templates.js';
import { isErrorResponse } from '../../src/types/index.js';
import { scriptedFetch, testDeps } from '../fixtures/fake-fetch.js';
import { TEMPLATES, TEMPLATE_BASIC_1, TEMPLATE_BASIC_1_MODERN } from '../fixtures/styles.js';

describe('listTemplates', () => {
  it('flattens groups into rows and marks the base variation', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: TEMPLATES }]);
    const res = await listTemplates({ ...testDeps(), fetchImpl });
    expect(calls[0].url).toMatch(/\/styles\/templates$/);
    expect(isErrorResponse(res)).toBe(false);
    if (isErrorResponse(res)) return;
    expect(res.groups).toBe(1);
    expect(res.templates).toEqual([
      {
        id: TEMPLATE_BASIC_1,
        group: 'Basic 1',
        variation: 'Base',
        description: 'The best way to get started.',
        isBase: true,
      },
      {
        id: TEMPLATE_BASIC_1_MODERN,
        group: 'Basic 1',
        variation: 'Modern',
        description: 'The best way to get started.',
        isBase: false,
      },
    ]);
  });

  it('wraps a 401', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 401, body: { code: 'key_invalid', message: 'x' } }]);
    const res = await listTemplates({ ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.code).toBe('key_invalid');
  });
});

describe('listTemplates with sparse data', () => {
  it('copes with a missing groups array and a group without variations', async () => {
    const { fetchImpl: f1 } = scriptedFetch([{ status: 200, body: {} }]);
    const r1 = await listTemplates({ ...testDeps(), fetchImpl: f1 });
    expect(!isErrorResponse(r1) && r1.groups).toBe(0);
    const { fetchImpl: f2 } = scriptedFetch([{ status: 200, body: { groups: [{ id: 'g', name: 'G' }] } }]);
    const r2 = await listTemplates({ ...testDeps(), fetchImpl: f2 });
    expect(!isErrorResponse(r2) && r2.templates).toEqual([]);
  });
});
