/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// What the file system may refuse when a verified map gets its final name: hard links (FAT,
// some network drives), a rename onto a file another program holds open, and the removal of
// a file. Each call goes to the real function unless a test makes it fail once.
const fsMock = vi.hoisted(() => ({ link: vi.fn(), rename: vi.fn(), rm: vi.fn() }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  fsMock.link.mockImplementation(real.link);
  fsMock.rename.mockImplementation(real.rename);
  fsMock.rm.mockImplementation(real.rm);
  return { ...real, link: fsMock.link, rename: fsMock.rename, rm: fsMock.rm };
});

const { mkdtemp, readFile, writeFile } = await import('node:fs/promises');
const { clearCatalogCache, downloadOfflineMap } = await import('../../src/services/offline-maps.js');
const { isErrorResponse } = await import('../../src/types/index.js');
const { NL_BYTES, fakeOfflineApi } = await import('../fixtures/offline-maps.js');

const CREDS = { baseUrl: 'https://fake.test/api/v1', apiKey: 'key', apiSecret: 'sec' };
const refusal = (code: string): Error => Object.assign(new Error(`${code}: refused`), { code });

async function download(overwrite = false, onFirstChunk?: (target: string) => void) {
  const target = join(await mkdtemp(join(tmpdir(), 'devkit-om-')), 'nl.cmap');
  const fake = fakeOfflineApi({ download: { onFirstChunk: () => onFirstChunk?.(target) } });
  const result = await downloadOfflineMap(
    { capability: 15, mapVersion: '7.546', standardCatalog: false, country: 'NLD', path: target, overwrite },
    {},
    { ...CREDS, fetchImpl: fake.fetchImpl }
  );
  return { target, result };
}

beforeEach(() => clearCatalogCache());

describe('downloadOfflineMap: putting the verified file in place', () => {
  it('renames the file where the file system has no hard links', async () => {
    fsMock.link.mockRejectedValueOnce(refusal('EPERM'));
    const { target, result } = await download();
    expect(!isErrorResponse(result) && result.path).toBe(target);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
  });

  it('still keeps a file that appeared meanwhile, where there are no hard links', async () => {
    fsMock.link.mockRejectedValueOnce(refusal('EPERM'));
    const { target, result } = await download(false, (path) => void writeFile(path, 'theirs'));
    expect(isErrorResponse(result) && result.status_code).toBe(409);
    expect(await readFile(target, 'utf-8')).toBe('theirs');
    expect(await readFile(target + '.part')).toEqual(Buffer.from(NL_BYTES));
  });

  it('says where the verified file is when it cannot be moved', async () => {
    fsMock.rename.mockRejectedValueOnce(refusal('EBUSY'));
    const { target, result } = await download(true);
    expect(isErrorResponse(result) && result).toMatchObject({ code: 'validation', status_code: 500 });
    expect(isErrorResponse(result) && result.error).toMatch(
      /^The map was downloaded and verified, but could not be put at .*nl\.cmap: EBUSY: refused\. It is kept in .*nl\.cmap\.part; /
    );
    expect(await readFile(target + '.part')).toEqual(Buffer.from(NL_BYTES));
  });

  it('succeeds when a file it no longer needs cannot be removed', async () => {
    fsMock.rm.mockRejectedValueOnce(refusal('EBUSY'));
    const { target, result } = await download();
    expect(!isErrorResponse(result) && result.verified).toBe('sha256');
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });
});
