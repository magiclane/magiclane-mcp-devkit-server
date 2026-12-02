/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which live tests run for each MAGICLANE_TOOLSETS and set of keys, and what the test run
 * prints about it (test/globalSetup.ts). Every case passes its own environment, so the
 * developer's .env plays no part.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  hasLiveSecretKey,
  hasLiveOfflineMapsKeys,
  liveKeyReport,
  offlineMapsLiveTestsEnabled,
  useRunFolder,
} from './globalSetup.js';

const SECRET = { MAGICLANE_SECRET_KEY: `mlsk_${'a'.repeat(43)}` };
const OFFLINE = { MAGICLANE_OFFLINE_MAPS_API_KEY: 'token', MAGICLANE_OFFLINE_MAPS_SECRET: 'secret' };

const report = (env: Record<string, string | undefined>, envFile?: Record<string, string>): string[] =>
  liveKeyReport(env, envFile).map(({ level, text }) => `${level}: ${text}`);

/** The shape of an API key: a JWT (made up here, and never a real one). */
const API_KEY = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${'e'.repeat(200)}.${'s'.repeat(43)}`;

describe('live test keys', () => {
  it('reports nothing when every key of the chosen toolsets is set', () => {
    expect(report({ ...SECRET, ...OFFLINE })).toEqual([]);
    expect(report({ ...SECRET, ...OFFLINE, MAGICLANE_TOOLSETS: 'all' })).toEqual([]);
    expect(report({ ...SECRET, MAGICLANE_TOOLSETS: 'styles,projects' })).toEqual([]);
    expect(report({ ...OFFLINE, MAGICLANE_TOOLSETS: 'offline_maps' })).toEqual([]);
  });

  it('reports a missing secret key as an error naming only the portal toolsets chosen', () => {
    const [message, ...rest] = report({ MAGICLANE_TOOLSETS: 'styles' });
    expect(rest).toEqual([]);
    expect(message).toContain('error: ========');
    expect(message).toContain('  ERROR: MAGICLANE_SECRET_KEY is not set\n');
    expect(message).toContain('cp .env.example .env');
    expect(message).toContain('  MAGICLANE_SECRET_KEY=mlsk_your_key npm test');
    expect(message).toContain('The live styles tests were skipped.');
    expect(report({ MAGICLANE_TOOLSETS: 'styles,projects' })[0]).toContain(
      'The live styles and projects tests were skipped.'
    );
  });

  it('tells a placeholder key from a missing one, and says to edit .env rather than make one', () => {
    const env = { MAGICLANE_SECRET_KEY: 'mlsk_YOUR_KEY', MAGICLANE_TOOLSETS: 'projects' };
    const [message] = report(env, { MAGICLANE_SECRET_KEY: 'mlsk_YOUR_KEY' });
    expect(message).toContain('ERROR: MAGICLANE_SECRET_KEY still holds the placeholder from .env.example');
    expect(message).toContain('Replace it in .env with your secret key (mlsk_...), created under CLI & Access at');
    expect(message).not.toContain('cp .env.example');
    expect(hasLiveSecretKey({ MAGICLANE_SECRET_KEY: 'not_a_secret_key' })).toBe(false);
  });

  it('says a key that is set but is not a secret key is wrong, by its length, never by its value', () => {
    const env = { MAGICLANE_SECRET_KEY: API_KEY, MAGICLANE_TOOLSETS: 'styles,projects' };
    const [message, ...rest] = report(env, { MAGICLANE_SECRET_KEY: API_KEY });
    expect(rest).toEqual([]);
    expect(message).toMatch(/^error: /);
    expect(message).toContain('ERROR: MAGICLANE_SECRET_KEY is set, but not to a secret key');
    expect(message).toContain('The value set in .env is not a Magic Lane secret key, which starts with mlsk_.');
    expect(message).toContain('It looks like an API key, which apps use with the SDKs');
    // No length, of the value or of a secret key.
    expect(message).not.toMatch(/\d+ characters|48|${API_KEY.length}/);
    expect(message).toContain('The live styles and projects tests were skipped.');
    expect(message).not.toContain('cp .env.example');
    expect(message).not.toContain('not set\n');
    for (const part of API_KEY.split('.')) expect(message).not.toContain(part);
    expect(hasLiveSecretKey(env)).toBe(false);

    // Another value: no word about API keys.
    const other = report({ MAGICLANE_SECRET_KEY: 'sk-1234567890', MAGICLANE_TOOLSETS: 'styles' })[0];
    expect(other).toContain('is set, but not to a secret key');
    expect(other).not.toContain('API key');
  });

  it("says where a wrong key comes from: .env, or the shell, whose value wins over .env's", () => {
    const env = { MAGICLANE_SECRET_KEY: API_KEY, MAGICLANE_TOOLSETS: 'styles' };
    expect(report(env, { MAGICLANE_SECRET_KEY: `mlsk_${'b'.repeat(43)}` })[0]).toContain(
      "The value set in your shell's environment (which wins over .env) is not"
    );
    expect(report(env, {})[0]).toContain("The value set in your shell's environment is not");
    expect(report(env)[0]).toContain("The value set in your shell's environment is not");
  });

  it('warns about a secret key of the wrong length, which the portal would refuse, and runs the tests', () => {
    const env = { MAGICLANE_SECRET_KEY: 'mlsk_abc', MAGICLANE_TOOLSETS: 'styles' };
    const [message, ...rest] = report(env, { MAGICLANE_SECRET_KEY: 'mlsk_abc' });
    expect(rest).toEqual([]);
    expect(message).toMatch(/^warning: /);
    expect(message).toContain('WARNING: MAGICLANE_SECRET_KEY does not look complete');
    expect(message).toContain('The key set in .env starts with mlsk_, but is not as long as a secret key.');
    expect(message).toContain('the live styles tests fail with key_invalid.');
    expect(message).not.toMatch(/\d+ characters|48/);
    expect(message).not.toContain('mlsk_abc');
    expect(hasLiveSecretKey(env)).toBe(true);
  });

  it('with a .env file, says to set a missing key in it rather than copy .env.example', () => {
    const [message] = report({ MAGICLANE_TOOLSETS: 'styles' }, { OTHER: 'x' });
    expect(message).toContain('ERROR: MAGICLANE_SECRET_KEY is not set');
    expect(message).toContain('Set your secret key (mlsk_...) in .env.');
    expect(message).not.toContain('cp .env.example');
  });

  it('with offline_maps named, reports only its missing keys, as an error, and runs its tests', () => {
    const env = { ...SECRET, MAGICLANE_OFFLINE_MAPS_API_KEY: 'token', MAGICLANE_TOOLSETS: 'offline_maps' };
    const [message, ...rest] = report(env);
    expect(rest).toEqual([]);
    expect(message).toContain('  ERROR: MAGICLANE_OFFLINE_MAPS_SECRET is not set\n');
    expect(message).not.toContain('MAGICLANE_SECRET_KEY');
    expect(message).toContain('MAGICLANE_OFFLINE_MAPS_SECRET=your_value MAGICLANE_TOOLSETS=offline_maps npm test');
    expect(message).toContain('will FAIL');
    expect(offlineMapsLiveTestsEnabled(env)).toBe(true);

    const both = report({ MAGICLANE_TOOLSETS: 'offline-maps' })[0];
    expect(both).toContain('ERROR: MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET are not set');

    // Placeholders are told from missing keys, one by one.
    const kept = report({ MAGICLANE_OFFLINE_MAPS_API_KEY: 'YOUR_TOKEN', MAGICLANE_TOOLSETS: 'offline_maps' })[0];
    expect(kept).toContain(
      'ERROR: MAGICLANE_OFFLINE_MAPS_SECRET is not set, and MAGICLANE_OFFLINE_MAPS_API_KEY still holds the placeholder from .env.example'
    );
    const placeholders = report({
      MAGICLANE_OFFLINE_MAPS_API_KEY: 'YOUR_TOKEN',
      MAGICLANE_OFFLINE_MAPS_SECRET: 'YOUR_SECRET',
      MAGICLANE_TOOLSETS: 'offline_maps',
    })[0];
    expect(placeholders).toContain(
      'ERROR: MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET still hold the placeholders from .env.example'
    );
  });

  it('with all or no list, warns about missing offline maps keys and skips those tests', () => {
    // Only commas and spaces are no list either, as for the server.
    for (const toolsets of [undefined, '', 'all', ',', ' , ']) {
      const env = { ...SECRET, MAGICLANE_OFFLINE_MAPS_SECRET: 'secret', MAGICLANE_TOOLSETS: toolsets };
      const [message, ...rest] = report(env);
      expect(rest).toEqual([]);
      expect(message).toMatch(/^warning: /);
      expect(message).toContain('  WARNING: MAGICLANE_OFFLINE_MAPS_API_KEY is not set\n');
      expect(message).toContain('The Offline Maps API live tests were skipped.');
      expect(offlineMapsLiveTestsEnabled(env)).toBe(false);
    }
    expect(offlineMapsLiveTestsEnabled({ ...OFFLINE, MAGICLANE_TOOLSETS: 'all' })).toBe(true);
  });

  it('with all and no key at all, reports the secret key as an error and the offline keys as a warning', () => {
    expect(liveKeyReport({ MAGICLANE_TOOLSETS: 'all' }).map((m) => m.level)).toEqual(['error', 'warning']);
  });

  it('says nothing about offline maps when the list leaves it out', () => {
    expect(report({ ...SECRET, MAGICLANE_TOOLSETS: 'styles' })).toEqual([]);
    expect(offlineMapsLiveTestsEnabled({ ...OFFLINE, MAGICLANE_TOOLSETS: 'styles' })).toBe(false);
    expect(
      hasLiveOfflineMapsKeys({ MAGICLANE_OFFLINE_MAPS_API_KEY: 'YOUR_TOKEN', MAGICLANE_OFFLINE_MAPS_SECRET: 'secret' })
    ).toBe(false);
  });

  it('reports an unknown toolset name as an error, and runs no live test', () => {
    const [message, ...rest] = report({ ...SECRET, ...OFFLINE, MAGICLANE_TOOLSETS: 'maps' });
    expect(rest).toEqual([]);
    expect(message).toContain('ERROR: MAGICLANE_TOOLSETS is not valid');
    expect(message).toContain('maps');
    expect(offlineMapsLiveTestsEnabled({ ...OFFLINE, MAGICLANE_TOOLSETS: 'maps' })).toBe(false);
  });
});

describe('the folder of a test run', () => {
  it('holds everything the tests write, and is removed with all of it at the end', () => {
    const env: Record<string, string | undefined> = {};
    const remove = useRunFolder(env);
    const root = env.TMPDIR as string;
    // The same folder under each name a system reads its temporary folder from.
    expect(env).toEqual({ TMPDIR: root, TEMP: root, TMP: root });
    expect(basename(root)).toMatch(/^devkit-tests-/);
    // The run this test is part of has such a folder as its temporary folder, so this one was
    // made inside it, as every folder the tests make is.
    expect(basename(tmpdir())).toMatch(/^devkit-tests-/);
    expect(dirname(root)).toBe(tmpdir());

    mkdirSync(join(root, 'devkit-write-abc', 'deeper'), { recursive: true });
    writeFileSync(join(root, 'devkit-write-abc', 'deeper', 'key.txt'), 'x');
    remove();
    expect(existsSync(root)).toBe(false);
    // Removing it twice is harmless.
    expect(remove).not.toThrow();
  });
});
