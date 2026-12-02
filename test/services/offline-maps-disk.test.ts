/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A disk that fails while a map is being written: every write to a file opened from now on
// fails with `disk.error`, until it is cleared.
const disk = vi.hoisted(() => ({ error: undefined as NodeJS.ErrnoException | undefined }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    open: vi.fn(async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      const failure = disk.error;
      if (failure) {
        Object.defineProperty(handle, 'write', {
          value: async () => {
            throw failure;
          },
        });
      }
      return handle;
    }),
  };
});

const { clearCatalogCache, downloadOfflineMap } = await import('../../src/services/offline-maps.js');
const { isErrorResponse } = await import('../../src/types/index.js');
const { NL_BYTES, fakeOfflineApi } = await import('../fixtures/offline-maps.js');

const deps = () => ({
  baseUrl: 'https://fake.test/api/v1',
  apiKey: 'key',
  apiSecret: 'sec',
  fetchImpl: fakeOfflineApi().fetchImpl,
});
const dl = (path: string) => ({
  capability: 15,
  mapVersion: '7.546',
  overwrite: false,
  standardCatalog: false,
  country: 'NLD',
  path,
});
const failingWith = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: the write failed`), { code });

beforeEach(() => {
  clearCatalogCache();
  disk.error = undefined;
});

describe('downloadOfflineMap on a disk that fails', () => {
  it('says the disk is full, not that the API could not be reached, and resumes once there is room', async () => {
    const target = join(await mkdtemp(join(tmpdir(), 'devkit-disk-')), 'nl.cmap');
    disk.error = failingWith('ENOSPC');
    const full = await downloadOfflineMap(dl(target), {}, deps());
    expect(isErrorResponse(full) && full).toMatchObject({ code: 'validation', status_code: 507 });
    expect(isErrorResponse(full) && full.error).toMatch(
      /^The disk is full: .*nl\.cmap\.part could not be written\. Free some space first\. The 0 MB received so far are kept in .*nl\.cmap\.part; call download_offline_map again with the same arguments to resume\.$/
    );
    // The partial file and its info file stay, so the next call continues this download.
    expect((await stat(target + '.part')).size).toBe(0);
    expect(existsSync(target + '.part.json')).toBe(true);

    disk.error = undefined;
    const done = await downloadOfflineMap(dl(target), {}, deps());
    expect(!isErrorResponse(done) && done).toMatchObject({ path: target, verified: 'sha256' });
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('names any other write error by its code, without its message', async () => {
    const target = join(await mkdtemp(join(tmpdir(), 'devkit-disk-')), 'nl.cmap');
    disk.error = failingWith('EIO');
    const r = await downloadOfflineMap(dl(target), {}, deps());
    expect(isErrorResponse(r) && r).toMatchObject({ code: 'validation', status_code: 500 });
    expect(isErrorResponse(r) && r.error).toMatch(/^.*nl\.cmap\.part could not be written \(Error, EIO\)\. The /);
    expect(isErrorResponse(r) && r.error).not.toContain('the write failed');
  });
});
