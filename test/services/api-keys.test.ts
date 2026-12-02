/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listApiKeys, getApiKey, createApiKey, renameApiKey, toKeyView } from '../../src/services/api-keys.js';
import { isErrorResponse } from '../../src/types/index.js';
import { fakeSleep, pacedWrites, scriptedFetch, testDeps, timedFetch } from '../fixtures/fake-fetch.js';
import { asWindows } from '../fixtures/platform.js';

const PID = '7f3a9c1e-0000-4000-8000-000000000000';
const TOKEN = 'ml_live_abcdefghijklmnopqrstuvwxyz0123x9Qa';
const KEY = { id: 'k1', name: 'Production', expiresAt: 1798761600, last4: 'x9Qa', active: true, token: TOKEN };

/** A fetch that creates `path` while the portal answers, as another program might. */
function appearing(path: string, answer: typeof fetch): typeof fetch {
  return (async (...args: Parameters<typeof fetch>) => {
    await writeFile(path, 'THEIRS');
    return answer(...args);
  }) as typeof fetch;
}

describe('toKeyView', () => {
  it('masks, converts the expiry and flags expired keys', () => {
    expect(toKeyView(KEY, 1798761599)).toEqual({
      id: 'k1',
      name: 'Production',
      expiresAt: '2027-01-01T00:00:00.000Z',
      expired: false,
      masked: '…x9Qa',
      active: true,
    });
    expect(toKeyView({ ...KEY, active: undefined }, 1798761600).expired).toBe(true);
    expect(toKeyView({ ...KEY, active: undefined })).not.toHaveProperty('active');
  });
});

describe('api keys service', () => {
  it('lists active and disabled keys, masked', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 200,
        body: {
          keys: [{ ...KEY, token: undefined }],
          disabledKeys: [{ id: 'k2', name: 'Old one', expiresAt: 1, last4: 'zzzz' }],
        },
      },
      { status: 200, body: {} },
    ]);
    const r = await listApiKeys(PID, { ...testDeps(), fetchImpl });
    expect(calls[0].url).toMatch(new RegExp(`/projects/${PID}/keys$`));
    expect(!isErrorResponse(r) && r.active[0].masked).toBe('…x9Qa');
    expect(!isErrorResponse(r) && r.disabled[0].expired).toBe(true);
    const empty = await listApiKeys(PID, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(empty) && [empty.active, empty.disabled]).toEqual([[], []]);
  });

  it('get masks by default and reveals on request', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: KEY },
      { status: 200, body: KEY },
    ]);
    const masked = await getApiKey({ projectId: PID, keyId: 'k1' }, {}, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(masked) && masked.key.token).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain(TOKEN);
    const shown = await getApiKey({ projectId: PID, keyId: 'k1' }, { revealToken: true }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(shown) && shown.key.token).toBe(TOKEN);
  });

  it('over HTTP, the note sends the user to the portal instead of offering revealToken', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, body: KEY }]);
    const r = await getApiKey({ projectId: PID, keyId: 'k1' }, { localFiles: false }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(r) && r.notes).toEqual([
      'The full key is not shown: this server never shows it over HTTP. The user can see it in the developer portal.',
    ]);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('writes the token to a file and reports a write failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const path = join(dir, 'k.txt');
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: KEY },
      { status: 200, body: KEY },
    ]);
    const r = await getApiKey({ projectId: PID, keyId: 'k1' }, { tokenPath: path }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(r) && r.key.tokenSavedTo).toBe(path);
    expect(await readFile(path, 'utf-8')).toBe(TOKEN + '\n');

    // A file that appears at the path while the portal answers is kept, and the write fails.
    const late = join(dir, 'late.txt');
    const bad = await getApiKey(
      { projectId: PID, keyId: 'k1' },
      { tokenPath: late },
      { ...testDeps(), fetchImpl: appearing(late, fetchImpl) }
    );
    expect(isErrorResponse(bad) && bad.error).toContain('Could not write the API key');
    expect(await readFile(late, 'utf-8')).toBe('THEIRS');
  });

  it('create converts expiresAt and keeps the token out unless asked', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 201, body: KEY }]);
    const r = await createApiKey(
      { projectId: PID, name: 'Production', expiresAt: '2027-05-01' },
      {},
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].body).toEqual({ name: 'Production', expiresAt: Date.parse('2027-05-01') / 1000 });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('create refuses an unparseable expiresAt without calling the portal', async () => {
    const { fetchImpl, calls } = scriptedFetch([]);
    const r = await createApiKey(
      { projectId: PID, name: 'Production', expiresAt: 'soon' },
      {},
      { ...testDeps(), fetchImpl }
    );
    expect(calls).toHaveLength(0);
    expect(isErrorResponse(r) && r.code).toBe('validation');
  });

  it('create reports a created key whose file could not be written', async () => {
    // What can be seen beforehand is refused beforehand; this file appears while the key is made.
    const late = join(await mkdtemp(join(tmpdir(), 'devkit-')), 'k');
    const { fetchImpl } = scriptedFetch([{ status: 201, body: KEY }]);
    const r = await createApiKey(
      { projectId: PID, name: 'Production' },
      { tokenPath: late },
      { ...testDeps(), fetchImpl: appearing(late, fetchImpl) }
    );
    expect(isErrorResponse(r) && r.error).toMatch(/^The API key was created \(id k1\) but could not write/);
    expect(isErrorResponse(r) && r.error).toContain('get_api_key');
  });

  it('does not look for the key when the create used up the time of the call', async () => {
    const clock = { t: 5_000_000 };
    const { fetchImpl, calls } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { keys: [], disabledKeys: [] } },
    ]);
    const slow = ((...args: Parameters<typeof fetch>) => {
      clock.t += 48_000;
      return fetchImpl(...args);
    }) as typeof fetch;
    const res = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl: slow, sleep: fakeSleep().sleep, now: () => clock.t }
    );
    expect(calls.map((c) => c.method)).toEqual(['POST']);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^It is not known whether the API key was created\./);
    expect(said).toContain('the check that followed (it was not sent: this tool call had no time left for it).');
    expect(said).not.toContain('It changed nothing');
    expect(res).toMatchObject({ code: 'network' });
    expect(isErrorResponse(res) && res.sent).toBeUndefined();
    expect(said).toContain('Call list_api_keys and look for the name before calling create_api_key again.');
  });

  it('after a lost answer: adopts and reads back the key, or says it was probably not created', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    // A key made now without an expiry expires about 6 months later.
    const fresh = { ...KEY, expiresAt: Math.floor(Date.now() / 1000) + 183 * 86_400 };
    const { fetchImpl: f1, calls } = scriptedFetch([
      lost,
      { status: 200, body: { keys: [{ ...fresh, token: undefined }], disabledKeys: [] } },
      { status: 200, body: fresh },
    ]);
    const adopted = await createApiKey(
      { projectId: PID, name: 'Production' },
      { revealToken: true },
      { ...testDeps(), fetchImpl: f1, sleep: fakeSleep().sleep }
    );
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET', 'GET']);
    expect(!isErrorResponse(adopted) && adopted.key.token).toBe(TOKEN);
    expect(!isErrorResponse(adopted) && adopted.notes[0]).toContain('with the expiry a new key gets');

    const { fetchImpl: f2 } = scriptedFetch([lost, { status: 200, body: { keys: [], disabledKeys: [] } }]);
    const none = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl: f2, sleep: fakeSleep().sleep }
    );
    const noneSaid = isErrorResponse(none) ? none.error : '';
    expect(noneSaid).toMatch(/^The API key was probably not created: the create request failed \(/);
    expect(noneSaid).toContain('call list_api_keys once more and look for the name before calling create_api_key');
    expect(noneSaid).not.toContain('safe to call');

    // A list answer without its array says nothing of the keys: it is not "no key has the name".
    const { fetchImpl: f4 } = scriptedFetch([lost, { status: 200, body: {} }]);
    const noArray = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl: f4, sleep: fakeSleep().sleep }
    );
    const noArraySaid = isErrorResponse(noArray) ? noArray.error : '';
    expect(noArraySaid).toMatch(/^It is not known whether the API key was created\./);
    expect(noArraySaid).toContain('the check that followed (The API key list answer holds no list of keys).');

    const { fetchImpl: f3 } = scriptedFetch([
      lost,
      { status: 200, body: { keys: [{ ...KEY, token: undefined }], disabledKeys: [] } },
      { status: 500, body: { code: 'internal_error', message: 'x' } },
      { status: 500, body: { code: 'internal_error', message: 'x' } },
    ]);
    const unreadable = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl: f3, sleep: fakeSleep().sleep }
    );
    if (!isErrorResponse(unreadable)) throw new Error('expected an error');
    expect(unreadable.error).toMatch(
      /^It is not known whether the API key was created: .* could not be read to check whether it is the new one \(/
    );
    expect(unreadable.error).toMatch(/Look at it with get_api_key \(id k1\) before calling create_api_key again\.$/);
    // The error is the create's own: its code, not that of the read that failed.
    expect(unreadable.code).toBe('network');
  });

  it('when no time is left to read the key it found, says the outcome is not known, never that nothing changed', async () => {
    const clock = { t: 5_000_000 };
    // The create's answer is lost after 30 s and the list answers 16 s later: 4 s are left, too few for the read.
    const took = [30_000, 16_000];
    const { fetchImpl, calls } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 200, body: { keys: [{ ...KEY, token: undefined }], disabledKeys: [] } },
      { status: 200, body: KEY },
    ]);
    const slow = ((...args: Parameters<typeof fetch>) => {
      clock.t += took.shift() ?? 0;
      return fetchImpl(...args);
    }) as typeof fetch;
    const res = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl: slow, sleep: fakeSleep().sleep, now: () => clock.t }
    );
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET']);
    if (!isErrorResponse(res)) throw new Error('expected an error');
    // `sent: false` would say that nothing was changed, which is not known of the create.
    expect(res.sent).toBeUndefined();
    expect(res.code).toBe('network');
    expect(res.error).toMatch(/^It is not known whether the API key was created: the create request failed \(/);
    expect(res.error).toContain(
      'could not be read to check whether it is the new one (it was not sent: this tool call had no time left for ' +
        'it). Look at it with get_api_key (id k1) before calling create_api_key again.'
    );
    expect(res.error).not.toContain('It changed nothing');
  });

  it('keeps time for the list and the key when the answer to a create sent late is lost', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    try {
      // A key made now without an expiry expires about 6 months later.
      const fresh = { ...KEY, expiresAt: Math.floor(Date.now() / 1000) + 183 * 86_400 };
      // Writes are paced 20 s, and the create's answer never comes: it ends on its own timeout.
      const { fetchImpl, calls } = timedFetch([
        'hang',
        { ms: 1_000, status: 200, body: { keys: [{ ...fresh, token: undefined }], disabledKeys: [] } },
        { ms: 1_000, status: 200, body: fresh },
      ]);
      const pending = createApiKey(
        { projectId: PID, name: 'Production' },
        {},
        { ...testDeps(), limiter: pacedWrites(20_000), fetchImpl }
      );
      await vi.runAllTimersAsync();
      const res = await pending;
      // The create's timeout left 20 s: the list and the key were both read, and the key adopted.
      expect(calls).toEqual(['POST', 'GET', 'GET']);
      if (isErrorResponse(res)) throw new Error(`expected the key: ${res.error}`);
      expect(res.key.id).toBe('k1');
      expect(res.notes[0]).toContain('with the expiry a new key gets');
      expect(Date.now() - 5_000_000).toBeLessThanOrEqual(50_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a create the portal accepted, the key of that name is the new one, read or not', async () => {
    const unread = { status: 201, text: '' };
    const listed = { status: 200, body: { keys: [{ ...KEY, token: undefined }], disabledKeys: [] } };
    const create = (answers: Parameters<typeof scriptedFetch>[0]) =>
      createApiKey(
        { projectId: PID, name: 'Production' },
        { revealToken: true },
        { ...testDeps(), fetchImpl: scriptedFetch(answers).fetchImpl, sleep: fakeSleep().sleep }
      );

    // A key made now without an expiry expires about 6 months later.
    const fresh = { ...KEY, expiresAt: Math.floor(Date.now() / 1000) + 183 * 86_400 };
    const plain = await create([
      unread,
      { status: 200, body: { keys: [{ ...fresh, token: undefined }], disabledKeys: [] } },
      { status: 200, body: fresh },
    ]);
    if (isErrorResponse(plain)) throw new Error('expected the key');
    expect(plain.key.token).toBe(TOKEN);
    expect(plain.notes[0]).toBe(
      'The portal accepted the create request (HTTP 201) but its answer could not be read. The key named ' +
        '"Production" in the project is the new one, since key names are unique in a project.'
    );

    // An expiry other than a new key's does not make it an older key: the create was accepted.
    const odd = await create([unread, listed, { status: 200, body: KEY }]);
    if (isErrorResponse(odd)) throw new Error('expected the key');
    expect(odd.key.id).toBe('k1');
    expect(odd.notes[0]).toMatch(
      /is the new one, since key names are unique in a project\. It expires at .*, sooner than the 6 months a new key gets: check that this is what was asked\.$/
    );

    // The key cannot be read: it was created all the same, and the answer says so.
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    const unreadable = await create([unread, listed, broken, broken]);
    if (!isErrorResponse(unreadable)) throw new Error('expected an error');
    expect(unreadable).toMatchObject({ code: 'non_json', status_code: 201 });
    expect(unreadable.error).toMatch(
      /^The API key was created: the portal accepted the request \(HTTP 201\), but its answer could not be read, and neither could the key named "Production" that is now in the project \(/
    );
    expect(unreadable.error).toMatch(/Do not call create_api_key again: use get_api_key \(id k1\) to retrieve it\.$/);
    expect(unreadable.error).not.toContain('not known');
  });

  it('after a lost answer, adopts a key of that name only when its expiry is the one asked for', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const asked = '2027-05-01';
    const askedSeconds = Date.parse(asked) / 1000;
    const create = (found: Record<string, unknown>, expiresAt?: string) =>
      createApiKey(
        { projectId: PID, name: 'Production', expiresAt },
        {},
        {
          ...testDeps(),
          fetchImpl: scriptedFetch([
            lost,
            { status: 200, body: { keys: [{ ...KEY, token: undefined }], disabledKeys: [] } },
            { status: 200, body: found },
          ]).fetchImpl,
          sleep: fakeSleep().sleep,
        }
      );

    const same = await create({ ...KEY, expiresAt: askedSeconds }, asked);
    expect(!isErrorResponse(same) && same.notes[0]).toContain('with the expiry this call asked for');

    const other = await create(KEY, asked);
    const said = isErrorResponse(other) ? other.error : '';
    expect(said).toMatch(/^The API key was probably not created: the create request failed \(/);
    expect(said).toContain('expires at 2027-01-01T00:00:00.000Z, not at 2027-05-01T00:00:00.000Z as asked');
    expect(said).toContain('get_api_key (id k1)');
    expect(isErrorResponse(other) && other.code).toBe('network');

    // Without an expiry, a key that expires sooner than 6 months from now was made earlier.
    const older = await create(KEY);
    expect(isErrorResponse(older) && older.error).toContain(
      'expires at 2027-01-01T00:00:00.000Z, sooner than the 6 months a new key gets'
    );

    const never = await create({ ...KEY, expiresAt: null });
    expect(isErrorResponse(never) && never.error).toContain('in the project has no expiry, so it is probably an older');
  });

  it('create passes a definite refusal through', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 502, body: { code: 'api_key_not_created', message: 'x' } }]);
    const r = await createApiKey({ projectId: PID, name: 'Production' }, {}, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(r) && r.code).toBe('api_key_not_created');
  });

  it('rename sends only the name and returns the masked key', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { ...KEY, token: undefined, name: 'Production EU' } },
      { status: 404, body: { code: 'api_key_not_found', message: 'x' } },
    ]);
    const r = await renameApiKey({ projectId: PID, keyId: 'k1', name: 'Production EU' }, { ...testDeps(), fetchImpl });
    expect(calls[0].body).toEqual({ name: 'Production EU' });
    expect(!isErrorResponse(r) && r.name).toBe('Production EU');
    const missing = await renameApiKey(
      { projectId: PID, keyId: 'k9', name: 'Production EU' },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(missing) && missing.code).toBe('api_key_not_found');
  });
});

describe('api keys service: where the key file may be written', () => {
  it('refuses a network tokenPath before reading or creating a key', async () => {
    const { fetchImpl, calls } = scriptedFetch([]);
    const read = await asWindows(() =>
      getApiKey(
        { projectId: PID, keyId: 'k1' },
        { tokenPath: '\\\\server\\share\\k.txt' },
        { ...testDeps(), fetchImpl }
      )
    );
    expect(isErrorResponse(read) && read.error).toContain('network or device path');
    const created = await asWindows(() =>
      createApiKey(
        { projectId: PID, name: 'Production' },
        { tokenPath: '\\\\server\\share\\k.txt', overwrite: true },
        { ...testDeps(), fetchImpl }
      )
    );
    expect(isErrorResponse(created) && created.code).toBe('validation');
    expect(isErrorResponse(created) && created.error).toContain('network or device path');
    // No key was read, and none was created that could not be saved.
    expect(calls).toHaveLength(0);
  });

  it('refuses a tokenPath that cannot be written before creating a key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    await writeFile(join(dir, 'notes.txt'), 'my notes');
    const { fetchImpl, calls } = scriptedFetch([]);
    const create = (tokenPath: string, overwrite?: boolean) =>
      createApiKey({ projectId: PID, name: 'Production' }, { tokenPath, overwrite }, { ...testDeps(), fetchImpl });

    // A folder in the place of the file, even with overwrite.
    const folder = await create(dir, true);
    expect(isErrorResponse(folder) && folder.error).toContain('is not a file');
    // A file used as a folder.
    const under = await create(join(dir, 'notes.txt', 'key.txt'));
    expect(isErrorResponse(under) && under.error).toContain('cannot be created');
    // A folder that is a link to a drive that is not mounted (a junction, which Windows lets any user make).
    await symlink(join(dir, 'usb-drive'), join(dir, 'usb'), 'junction');
    const unmounted = await create(join(dir, 'usb', 'ci.key'));
    expect(isErrorResponse(unmounted) && unmounted.error).toContain('is a link to something that is not there');
    // A name the system refuses outright. On Windows the name check refuses it first, with its own words.
    const nul = await create(join(dir, 'ci\0.key'));
    expect(isErrorResponse(nul) && nul.error).toContain(
      process.platform === 'win32' ? 'Windows allows none of' : 'the system refuses the path'
    );
    // The home folder written as a shell writes it: the key would land in a new folder named ~.
    const home = await create('~/keys/ci.key');
    expect(isErrorResponse(home) && home.error).toContain('~ does not stand for a home folder');
    // A name Windows cannot use, which it reports as missing rather than as wrong.
    const odd = await asWindows(() => create(join(dir, 'ci<1>.key')));
    expect(isErrorResponse(odd) && odd.error).toContain('Windows allows none of < > " | ? *');
    // Each of these would have taken one of the project's two key slots for a key that could not be saved.
    expect(calls).toHaveLength(0);
  });

  it('keeps a file that exists unless overwrite is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const path = join(dir, 'notes.txt');
    await writeFile(path, 'my notes');
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: KEY }]);

    const kept = await getApiKey({ projectId: PID, keyId: 'k1' }, { tokenPath: path }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(kept) && kept.error).toContain('already exists and was not replaced');
    expect(calls).toHaveLength(0);
    expect(await readFile(path, 'utf-8')).toBe('my notes');

    const replaced = await getApiKey(
      { projectId: PID, keyId: 'k1' },
      { tokenPath: path, overwrite: true },
      { ...testDeps(), fetchImpl }
    );
    expect(!isErrorResponse(replaced) && replaced.key.tokenSavedTo).toBe(path);
    expect(await readFile(path, 'utf-8')).toBe(TOKEN + '\n');
  });
});

describe('api keys service, remaining paths', () => {
  it('masks a key whose last4 is missing', () => {
    expect(toKeyView({ ...KEY, last4: undefined as never }).masked).toBe('…');
  });

  it('a key read without its token is returned masked, even when a tokenPath was given', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const path = join(dir, 'k.txt');
    const noToken = { status: 200, body: { ...KEY, token: undefined } };
    const { fetchImpl } = scriptedFetch([noToken, noToken, noToken]);
    const r = await getApiKey({ projectId: PID, keyId: 'k1' }, { tokenPath: path }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(r) && r.key.masked).toBe('…x9Qa');
    expect(!isErrorResponse(r) && r.key).not.toHaveProperty('tokenSavedTo');
    await expect(readFile(path, 'utf-8')).rejects.toThrow();
    // The result says the key was not saved: the path was accepted, so silence would read as done.
    expect(!isErrorResponse(r) && r.notes).toEqual([
      `The portal did not return the full key, so it could not be written to ${path}.`,
    ]);

    const shown = await getApiKey({ projectId: PID, keyId: 'k1' }, { revealToken: true }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(shown) && shown.key).not.toHaveProperty('token');
    expect(!isErrorResponse(shown) && shown.notes).toEqual([
      'The portal did not return the full key, so it could not be shown.',
    ]);

    // Nothing was asked for, so nothing is said.
    const plain = await getApiKey({ projectId: PID, keyId: 'k1' }, {}, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(plain) && plain.notes).toEqual([]);
  });

  it('wraps a list failure', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 404, body: { code: 'project_not_found', message: 'x' } }]);
    const r = await listApiKeys(PID, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not list the API keys: /);
    expect(isErrorResponse(r) && r.code).toBe('project_not_found');
  });

  it('after a lost answer, a failing list check says the outcome is unknown', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 0, throws: new TypeError('fetch failed') },
      { status: 500, body: { code: 'internal_error', message: 'x' } },
      { status: 500, body: { code: 'internal_error', message: 'x' } },
    ]);
    const r = await createApiKey(
      { projectId: PID, name: 'Production' },
      {},
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    const said = isErrorResponse(r) ? r.error : '';
    expect(said).toMatch(/^It is not known whether the API key was created\./);
    expect(said).toContain('(Could not list the API keys: ');
    expect(said).toContain('Call list_api_keys and look for the name before calling create_api_key again.');
    expect(said).not.toContain('safe to call');
    expect(isErrorResponse(r) && r.code).toBe('network');
  });

  it('writes the name it looks for into the always-printed warning cut short and in plain ASCII', async () => {
    const console_ = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { fetchImpl } = scriptedFetch([
        { status: 0, throws: new TypeError('fetch failed') },
        { status: 200, body: { keys: [] } },
      ]);
      await createApiKey(
        { projectId: PID, name: 'Web\u202estaging' },
        {},
        { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
      );
      const lines = console_.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('create_api_key outcome'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /\[WARN\]: create_api_key outcome unknown \(network\); checking for "Web\\u202estaging"$/
      );
    } finally {
      console_.mockRestore();
    }
  });
});
