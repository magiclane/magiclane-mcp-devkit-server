/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { epochToIso, describePublished } from '../../src/utils/dates.js';

describe('dates', () => {
  it('converts epoch seconds to ISO', () => {
    expect(epochToIso(1768469400)).toBe('2026-01-15T09:30:00.000Z');
    expect(epochToIso(null)).toBeNull();
    expect(epochToIso(Number.NaN)).toBeNull();
  });

  it('spells out never published', () => {
    expect(describePublished(null)).toBe('never published');
    expect(describePublished(1729086011)).toBe('2024-10-16T13:40:11.000Z');
  });
});
