/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import {
  CreateProjectParametersSchema,
  UpdateProjectParametersSchema,
  ProjectOriginsSchema,
  OfflineMapsKeySchema,
  ProjectIdSchema,
} from '../../../src/schemas/projects/project-parameters.js';
import {
  CreateApiKeyParametersSchema,
  CreateApiKeyRemoteParametersSchema,
  GetApiKeyParametersSchema,
  GetApiKeyRemoteParametersSchema,
  RenameApiKeyParametersSchema,
  isoToEpochSeconds,
  ExpiresAtSchema,
} from '../../../src/schemas/projects/api-key-parameters.js';

const PID = '7f3a9c1e-0000-4000-8000-000000000000';

describe('project schemas (portal limits, client-side)', () => {
  it('project names are 6-64 characters, trimmed, without control characters', () => {
    expect(CreateProjectParametersSchema.safeParse({ name: '  Fleet tracker ' }).data?.name).toBe('Fleet tracker');
    expect(CreateProjectParametersSchema.safeParse({ name: 'Short' }).success).toBe(false);
    expect(CreateProjectParametersSchema.safeParse({ name: 'x'.repeat(65) }).success).toBe(false);
    expect(CreateProjectParametersSchema.safeParse({ name: 'x'.repeat(64) }).success).toBe(true);
    expect(CreateProjectParametersSchema.safeParse({ name: 'Line\nbreak' }).success).toBe(false);
  });

  it('origins: up to 100 non-empty entries without spaces', () => {
    expect(ProjectOriginsSchema.safeParse(['https://a.example.com', '*.example.com']).success).toBe(true);
    expect(ProjectOriginsSchema.safeParse(['']).success).toBe(false);
    expect(ProjectOriginsSchema.safeParse(['https://a b.com']).success).toBe(false);
    expect(ProjectOriginsSchema.safeParse(Array.from({ length: 101 }, (_, i) => `https://h${i}.com`)).success).toBe(
      false
    );
    expect(ProjectOriginsSchema.safeParse([]).success).toBe(true);
  });

  it('offline maps keys allow only letters, digits and -._~', () => {
    expect(OfflineMapsKeySchema.safeParse('abc-1.2_3~').success).toBe(true);
    expect(OfflineMapsKeySchema.safeParse('a/b').success).toBe(false);
    expect(OfflineMapsKeySchema.safeParse('').success).toBe(false);
  });

  it('update needs a UUID and at least one field', () => {
    expect(UpdateProjectParametersSchema.safeParse({ projectId: PID, description: '' }).success).toBe(true);
    expect(UpdateProjectParametersSchema.safeParse({ projectId: PID }).success).toBe(false);
    expect(ProjectIdSchema.safeParse('fleet').success).toBe(false);
  });
});

describe('API key schemas', () => {
  it('key names are 6-64 characters', () => {
    expect(RenameApiKeyParametersSchema.safeParse({ projectId: PID, keyId: 'k', name: 'Prod' }).success).toBe(false);
    expect(RenameApiKeyParametersSchema.safeParse({ projectId: PID, keyId: 'k', name: 'Production' }).success).toBe(
      true
    );
    expect(RenameApiKeyParametersSchema.safeParse({ projectId: PID, keyId: '', name: 'Production' }).success).toBe(
      false
    );
  });

  it('key names refuse line breaks, tabs and other control characters, like project names', () => {
    const rename = (name: string) => RenameApiKeyParametersSchema.safeParse({ projectId: PID, keyId: 'k1', name });
    expect(rename('Production EU – web').success).toBe(true);
    for (const name of ['Production\nforged log line', 'Production\tEU', 'Production\u0000', 'Production\u009b']) {
      const parsed = rename(name);
      expect(parsed.success, JSON.stringify(name)).toBe(false);
      expect(parsed.error?.issues[0].message).toBe(
        'an API key name must not contain line breaks, tabs or other control characters'
      );
    }
  });

  it('key ids are letters, digits, - and _ only, so that no id can change the request path', () => {
    const get = (keyId: string) => GetApiKeyParametersSchema.safeParse({ projectId: PID, keyId });
    // The portal's ids are UUIDs.
    expect(get('a76c89df-f0b8-4d11-b4c8-937debb916d9').success).toBe(true);
    expect(get('key_1').success).toBe(true);
    // "/keys/.." becomes "/projects/{id}/", the project's own path: a rename would go there.
    for (const keyId of ['.', '..', '../x', 'a/b', 'a%2Fb', 'k 1', 'k1?x=1', 'k1#x']) {
      const parsed = get(keyId);
      expect(parsed.success, keyId).toBe(false);
      expect(parsed.error?.issues[0].message).toContain('letters, digits, - and _ only');
    }
    expect(RenameApiKeyParametersSchema.safeParse({ projectId: PID, keyId: '..', name: 'Production' }).success).toBe(
      false
    );
  });

  it('expiresAt is an ISO date in the future and at most 10 years ahead', () => {
    const inAYear = new Date(Date.now() + 365 * 86400_000).toISOString().slice(0, 10);
    expect(
      CreateApiKeyParametersSchema.safeParse({ projectId: PID, name: 'Production', expiresAt: inAYear }).success
    ).toBe(true);
    expect(
      CreateApiKeyParametersSchema.safeParse({ projectId: PID, name: 'Production', expiresAt: '2001-01-01' }).success
    ).toBe(false);
    expect(
      CreateApiKeyParametersSchema.safeParse({ projectId: PID, name: 'Production', expiresAt: '2199-01-01' }).success
    ).toBe(false);
    expect(
      CreateApiKeyParametersSchema.safeParse({ projectId: PID, name: 'Production', expiresAt: 'soon' }).success
    ).toBe(false);
  });

  it('revealToken defaults to false; revealToken and tokenPath exist only in the local variant', () => {
    expect(GetApiKeyParametersSchema.parse({ projectId: PID, keyId: 'k' }).revealToken).toBe(false);
    expect(Object.keys(CreateApiKeyParametersSchema.shape)).toEqual(
      expect.arrayContaining(['revealToken', 'tokenPath'])
    );
    for (const remote of [CreateApiKeyRemoteParametersSchema, GetApiKeyRemoteParametersSchema]) {
      expect(Object.keys(remote.shape)).not.toContain('tokenPath');
      expect(Object.keys(remote.shape)).not.toContain('revealToken');
    }
  });

  it('isoToEpochSeconds accepts dates and date-times and rejects the rest', () => {
    expect(isoToEpochSeconds('2027-05-01')).toBe(Date.parse('2027-05-01T00:00:00Z') / 1000);
    expect(isoToEpochSeconds('2027-05-01T12:00:00Z')).toBe(Date.parse('2027-05-01T12:00:00Z') / 1000);
    expect(isoToEpochSeconds('2027-05-01T14:00:00+02:00')).toBe(Date.parse('2027-05-01T12:00:00Z') / 1000);
    expect(isoToEpochSeconds('1798761600')).toBeUndefined();
    expect(isoToEpochSeconds('May 1st')).toBeUndefined();
    expect(isoToEpochSeconds('2027-13-45')).toBeUndefined();
  });

  it('isoToEpochSeconds takes a date-time without an offset as UTC, wherever the server runs', () => {
    const noon = Date.parse('2027-05-01T12:00:00Z') / 1000;
    expect(isoToEpochSeconds('2027-05-01T12:00:00')).toBe(noon);
    expect(isoToEpochSeconds('2027-05-01 12:00:00')).toBe(noon);
    expect(isoToEpochSeconds('2027-05-01T12:00')).toBe(noon);
    expect(isoToEpochSeconds(' 2027-05-01T12:00:00.500Z ')).toBe(noon);
    // A time that is none.
    expect(isoToEpochSeconds('2027-05-01T99:99')).toBeUndefined();
    expect(isoToEpochSeconds('2027-05-01T')).toBeUndefined();
  });

  it('isoToEpochSeconds refuses a day its month does not have, which the date parser would move on', () => {
    for (const none of ['2027-02-30', '2027-02-29', '2027-04-31', '2027-00-10', '2027-05-00', '2027-02-30T10:00:00Z']) {
      expect(isoToEpochSeconds(none), none).toBeUndefined();
    }
    // The last day of a month, and of February in a leap year.
    expect(isoToEpochSeconds('2027-04-30')).toBe(Date.parse('2027-04-30T00:00:00Z') / 1000);
    expect(isoToEpochSeconds('2028-02-29')).toBe(Date.parse('2028-02-29T00:00:00Z') / 1000);
    expect(ExpiresAtSchema.safeParse('2027-02-30').success).toBe(false);
  });
});
