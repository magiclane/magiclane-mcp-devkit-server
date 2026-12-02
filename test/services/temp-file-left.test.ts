/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A temporary file that cannot be removed, as when another program holds it or the folder's
// permissions change between the write and the removal. Everything else is real.
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rm: vi.fn(async () => {
    throw Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' });
  }),
}));

const { getApiKey } = await import('../../src/services/api-keys.js');
const { downloadStyle } = await import('../../src/services/style-download.js');
const { isErrorResponse } = await import('../../src/types/index.js');
const { scriptedFetch, testDeps } = await import('../fixtures/fake-fetch.js');
const { STYLE_ID } = await import('../fixtures/styles.js');

describe('a temporary file that cannot be removed after the write worked', () => {
  it('get_api_key says so and names the file, which holds the key too', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const path = join(dir, 'k.txt');
    const token = 'ml_live_abcdefghijklmnopqrstuvwxyz0123x9Qa';
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: { id: 'k1', name: 'Production', expiresAt: 1798761600, last4: 'x9Qa', token } },
    ]);
    const r = await getApiKey(
      { projectId: '7f3a9c1e-0000-4000-8000-000000000000', keyId: 'k1' },
      { tokenPath: path },
      { ...testDeps(), fetchImpl }
    );
    if (isErrorResponse(r)) throw new Error(r.error);
    // The key file is written and is whole: the file that stayed is not emptied, as it may be
    // another name of the key file.
    expect(r.key.tokenSavedTo).toBe(path);
    expect(await readFile(path, 'utf-8')).toBe(token + '\n');
    const left = (await readdir(dir)).filter((name) => name !== 'k.txt');
    expect(left).toHaveLength(1);
    expect(r.notes).toContain(
      `A temporary file beside it, ${join(dir, left[0]!)}, could not be removed. It holds the key too, readable ` +
        'only by the user: tell the user to delete it.'
    );
    // The key itself is in no note.
    expect(r.notes.join(' ')).not.toContain(token);
  });

  it('download_style says so in its note', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const path = join(dir, 'night.style');
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: 'BIN', headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const r = await downloadStyle({ id: STYLE_ID, format: 'proto', path }, { ...testDeps(), fetchImpl });
    if (isErrorResponse(r)) throw new Error(r.error);
    expect(r.path).toBe(path);
    const left = (await readdir(dir)).filter((name) => name !== 'night.style');
    expect(left).toHaveLength(1);
    expect(r.note).toMatch(/^Built from the last saved content of the style/);
    expect(r.note).toContain(
      `A temporary file beside it, ${join(dir, left[0]!)}, could not be removed and can be deleted.`
    );
  });
});
