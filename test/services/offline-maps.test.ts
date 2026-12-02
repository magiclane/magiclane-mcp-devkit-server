/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore netherlandsosm
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import {
  catalogCacheSize,
  clearCatalogCache,
  downloadOfflineMap,
  fetchCatalog,
  listMapVersions,
  listOfflineMaps,
  resolveFile,
} from '../../src/services/offline-maps.js';
import type {
  DownloadOfflineMapParameters,
  ListOfflineMapsParameters,
} from '../../src/schemas/offline-maps/offline-maps-parameters.js';
import { isErrorResponse } from '../../src/types/index.js';
import { OFFLINE_MAPS_API } from '../../src/config/constants.js';
import { BASEMAP_BYTES, CATALOG, NL_BYTES, NSW_BYTES, VIC_BYTES, fakeOfflineApi } from '../fixtures/offline-maps.js';
import type { DownloadBehaviour } from '../fixtures/offline-maps.js';
import { asLocalShare, asWindows } from '../fixtures/platform.js';

const CREDS = { baseUrl: 'https://fake.test/api/v1', apiKey: 'key', apiSecret: 'sec' };
const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), 'devkit-om-'));

const list = (over: Partial<ListOfflineMapsParameters> = {}): ListOfflineMapsParameters => ({
  capability: 'latest',
  mapVersion: 'latest',
  limit: 50,
  includeChecksums: false,
  standardCatalog: false,
  ...over,
});

const dl = (path: string, over: Partial<DownloadOfflineMapParameters> = {}): DownloadOfflineMapParameters => ({
  capability: 15,
  mapVersion: '7.546',
  overwrite: false,
  standardCatalog: false,
  path,
  ...over,
});

function api(options: { catalog?: unknown; versions?: unknown; download?: DownloadBehaviour } = {}) {
  const fake = fakeOfflineApi(options);
  return { ...fake, deps: { ...CREDS, fetchImpl: fake.fetchImpl } };
}

/**
 * Leaves the tool's own partial file of the Netherlands map beside `target`, holding the first
 * `bytes` bytes: a download whose connection ended early.
 */
async function startedDownload(
  target: string,
  bytes: number,
  options: Parameters<typeof api>[0] = {},
  over: Partial<DownloadOfflineMapParameters> = {}
): Promise<void> {
  const { deps } = api({ ...options, download: { cutAfter: bytes } });
  const cut = await downloadOfflineMap(dl(target, { country: 'NLD', ...over }), {}, deps);
  expect(isErrorResponse(cut) && cut.code).toBe('network');
  expect((await stat(target + '.part')).size).toBe(bytes);
}

/** Whether a download request went out. */
const downloaded = (calls: { url: URL }[]): boolean => calls.some((c) => c.url.pathname.endsWith('/download'));

beforeEach(() => clearCatalogCache());

describe('listMapVersions', () => {
  it('returns the versions newest first with the latest named', async () => {
    const { deps, calls } = api();
    const r = await listMapVersions({ capability: 15, standardCatalog: true }, deps);
    expect(r).toMatchObject({ capability: 15, catalog: 'standard', latest: '7.546', versions: ['7.546', '7.545'] });
    expect(calls[0].url.search).toBe('?capability=15&map_type=standard');
  });

  it('copes with an empty or missing list', async () => {
    const { deps } = api({ versions: { capability: 3 } });
    const r = await listMapVersions({ capability: 'latest', standardCatalog: false }, deps);
    expect(r).toMatchObject({ catalog: 'account', versions: [] });
    expect(r).not.toHaveProperty('latest');
  });

  it('wraps an API failure', async () => {
    const r = await listMapVersions({ capability: 'latest', standardCatalog: false }, { ...CREDS, apiKey: '' });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not list the map versions: MAGICLANE_OFFLINE_MAPS_API_KEY/);
  });
});

describe('fetchCatalog', () => {
  it('keeps a catalog for ten minutes per capability, version and catalog', async () => {
    const { deps, calls } = api();
    let t = 0;
    const now = (): number => t;
    await fetchCatalog({ capability: 15, mapVersion: '7.546' }, deps, now);
    await fetchCatalog({ capability: 15, mapVersion: '7.546' }, deps, now);
    expect(calls).toHaveLength(1);
    await fetchCatalog({ capability: 15, mapVersion: '7.546', standardCatalog: true }, deps, now);
    expect(calls).toHaveLength(2);
    t = 10 * 60 * 1000;
    await fetchCatalog({ capability: 15, mapVersion: '7.546' }, deps, now);
    expect(calls).toHaveLength(3);
    expect(calls[0].url.search).toBe('?capability=15&map_version=7.546');
  });

  it('drops the catalogs older than ten minutes when it keeps another', async () => {
    const { deps, calls } = api();
    let t = 0;
    const now = (): number => t;
    await fetchCatalog({ capability: 15, mapVersion: '7.546' }, deps, now);
    t = 5 * 60 * 1000;
    await fetchCatalog({ capability: 14, mapVersion: '7.546' }, deps, now);
    expect(catalogCacheSize()).toBe(2);
    t = 10 * 60 * 1000;
    await fetchCatalog({ capability: 13, mapVersion: '7.546' }, deps, now);
    // The first is ten minutes old and gone; the second, five minutes old, is kept.
    expect(catalogCacheSize()).toBe(2);
    await fetchCatalog({ capability: 14, mapVersion: '7.546' }, deps, now);
    expect(calls).toHaveLength(3);
  });

  it('keeps at most a set number of catalogs, however many versions and capabilities are asked for', async () => {
    const { deps, calls } = api();
    const now = (): number => 0;
    // Each spelling of a version is a catalog of its own.
    const spellings = Array.from(
      { length: OFFLINE_MAPS_API.CATALOG_CACHE_MAX_ENTRIES },
      (_, i) => '0'.repeat(i) + '7.546'
    );
    for (const mapVersion of spellings) await fetchCatalog({ capability: 15, mapVersion }, deps, now);
    expect(catalogCacheSize()).toBe(OFFLINE_MAPS_API.CATALOG_CACHE_MAX_ENTRIES);
    await fetchCatalog({ capability: 15, mapVersion: spellings[0] }, deps, now);
    expect(calls).toHaveLength(spellings.length);
    // One more is kept in place of all of them.
    await fetchCatalog({ capability: 999, mapVersion: '7.546' }, deps, now);
    expect(catalogCacheSize()).toBe(1);
    await fetchCatalog({ capability: 15, mapVersion: spellings[0] }, deps, now);
    expect(calls).toHaveLength(spellings.length + 2);
  });

  it('refuses a body that is not a catalog', async () => {
    for (const body of [
      null,
      { map_url: [] },
      { map_url: [], basemap_url: null, map_version: '1.1' },
      { map_url: [], basemap_url: {} },
    ]) {
      clearCatalogCache();
      const r = await fetchCatalog({ capability: 1, mapVersion: '1.1' }, api({ catalog: body }).deps);
      expect(isErrorResponse(r) && r.code).toBe('non_json');
    }
  });

  it('wraps an API failure', async () => {
    const r = await fetchCatalog({ capability: 1, mapVersion: '1.1' }, { ...CREDS, apiKey: '' });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not read the offline maps catalog/);
  });
});

describe('listOfflineMaps', () => {
  it('says how to download a map on the local server, and that the HTTP server does not', async () => {
    const local = await listOfflineMaps(list(), api().deps);
    if (isErrorResponse(local)) throw new Error(local.error);
    expect(local.note).toMatch(/^Download with download_offline_map, giving this mapVersion/);

    const remote = await listOfflineMaps(list(), api().deps, { localFiles: false });
    if (isErrorResponse(remote)) throw new Error(remote.error);
    expect(remote.note).toMatch(
      /^This server does not download map files; the local server does, with this mapVersion/
    );
    expect(remote.note).not.toContain('download_offline_map');
    // What every device needs to know is said on both: the notes end the same way.
    const end = 'the world basemap). ';
    expect(remote.note.slice(remote.note.indexOf(end))).toBe(local.note.slice(local.note.indexOf(end)));
    expect(local.note.indexOf(end)).toBeGreaterThan(0);
  });

  it('lists the whole catalog with counts per continent and no checksums', async () => {
    const r = await listOfflineMaps(list(), api().deps);
    if (isErrorResponse(r)) throw new Error(r.error);
    expect(r).toMatchObject({ mapVersion: '7.546', isPatch: false, totalMaps: 3, matched: 3 });
    expect(r.continents).toEqual({ Europe: 1, Oceania: 2 });
    expect(r.basemap).toEqual({ path: 'basemap/WM_7_546.map', sizeBytes: BASEMAP_BYTES.length, sizeMB: 0 });
    expect(r.maps[0]).toEqual({
      contentId: 553648134,
      continent: 'Europe',
      country: 'Netherlands',
      countryIso: 'NLD',
      path: 'NetherlandsOSM_7_546.cmap',
      sizeBytes: NL_BYTES.length,
      sizeMB: 0,
    });
    expect(r.maps[1].state).toBe('New South Wales');
    expect(r.note).not.toContain('Showing');
  });

  it('filters by continent, country (ISO or name), state and text, in any case', async () => {
    const { deps } = api();
    const names = async (over: Partial<ListOfflineMapsParameters>): Promise<string[]> => {
      const r = await listOfflineMaps(list(over), deps);
      return isErrorResponse(r) ? [] : r.maps.map((m) => m.path);
    };
    expect(await names({ continent: 'europe' })).toEqual(['NetherlandsOSM_7_546.cmap']);
    expect(await names({ country: 'aus' })).toHaveLength(2);
    expect(await names({ country: 'Australia', state: 'victoria' })).toEqual(['Australia_Victoria_7_546.map']);
    expect(await names({ query: 'WALES' })).toEqual(['Australia_New South Wales_7_546.map']);
    expect(await names({ query: 'osm' })).toEqual(['NetherlandsOSM_7_546.cmap']);
    expect(await names({ state: 'Victoria' })).toEqual(['Australia_Victoria_7_546.map']);
  });

  it('adds the checksums on request and says when the limit cut the list', async () => {
    const r = await listOfflineMaps(list({ includeChecksums: true, limit: 1 }), api().deps);
    if (isErrorResponse(r)) throw new Error(r.error);
    expect(r.maps).toHaveLength(1);
    expect(r.maps[0]).toMatchObject({ crc32: '50abc957', md5: expect.any(String), sha256: expect.any(String) });
    expect(r.basemap).toMatchObject({ crc32: '00', sha256: expect.any(String) });
    expect(r.basemap).not.toHaveProperty('md5');
    expect(r.note).toMatch(/^Showing 1 of 3 matching maps/);
  });

  it('counts maps without a continent as Other and reports a patch', async () => {
    const catalog = { ...CATALOG, is_patch: 1, map_url: [{ content_id: 1, path: 'x.map', size: 2_621_440 }] };
    const r = await listOfflineMaps(list({ includeChecksums: true }), api({ catalog }).deps);
    if (isErrorResponse(r)) throw new Error(r.error);
    expect(r.isPatch).toBe(true);
    expect(r.continents).toEqual({ Other: 1 });
    expect(r.maps[0]).toEqual({ contentId: 1, path: 'x.map', sizeBytes: 2_621_440, sizeMB: 2.5 });
  });

  it('returns a catalog failure', async () => {
    const r = await listOfflineMaps(list(), { ...CREDS, apiKey: '' });
    expect(isErrorResponse(r) && r.code).toBe('config');
  });
});

describe('resolveFile', () => {
  it('finds the basemap by name or path', () => {
    expect(resolveFile(CATALOG, { file: 'BASEMAP' })).toMatchObject({ selector: 'basemap' });
    expect(resolveFile(CATALOG, { file: 'basemap/WM_7_546.map' })).toMatchObject({ selector: 'basemap' });
  });

  it('finds a map by path (exact, then any case), contentId or country and state', () => {
    expect(resolveFile(CATALOG, { file: 'NetherlandsOSM_7_546.cmap' })).toMatchObject({
      selector: 'NetherlandsOSM_7_546.cmap',
    });
    expect(resolveFile(CATALOG, { file: 'netherlandsosm_7_546.CMAP' })).toMatchObject({
      selector: 'NetherlandsOSM_7_546.cmap',
    });
    expect(resolveFile(CATALOG, { contentId: 1002 })).toMatchObject({ selector: 'Australia_Victoria_7_546.map' });
    expect(resolveFile(CATALOG, { country: 'nld' })).toMatchObject({ selector: 'NetherlandsOSM_7_546.cmap' });
    expect(resolveFile(CATALOG, { country: 'AUS', state: 'Victoria' })).toMatchObject({
      selector: 'Australia_Victoria_7_546.map',
    });
  });

  it('says what is missing', () => {
    for (const [sel, text] of [
      [{ file: 'Nowhere.map' }, 'no file "Nowhere.map"'],
      [{ contentId: 9 }, 'no map with contentId 9'],
      [{ country: 'FRA' }, 'no map for country "FRA"'],
      [{ country: 'AUS', state: 'Tasmania' }, 'no map for state "Tasmania" of "AUS"'],
    ] as const) {
      const r = resolveFile(CATALOG, sel);
      expect(isErrorResponse(r) && r).toMatchObject({ status_code: 404, code: 'not_found' });
      expect(isErrorResponse(r) && r.error).toContain(text);
    }
  });

  it('asks for the state of a country split into states, listing them', () => {
    const r = resolveFile(CATALOG, { country: 'Australia' });
    expect(isErrorResponse(r) && r.code).toBe('validation');
    expect(isErrorResponse(r) && r.error).toContain('one of: New South Wales, Victoria)');
  });

  it('shortens a long list of states', () => {
    const many = {
      ...CATALOG,
      map_url: Array.from({ length: 35 }, (_, i) => ({
        content_id: i,
        country_iso: 'BRA',
        path: `b${i}.map`,
        size: 1,
        ...(i % 2 ? { state: `S${i}` } : {}),
      })),
    };
    const r = resolveFile(many, { country: 'BRA' });
    expect(isErrorResponse(r) && r.error).toContain('b0.map, S1,');
    expect(isErrorResponse(r) && r.error).toContain(', …)');
  });
});

describe('downloadOfflineMap', () => {
  it('downloads into a folder under the catalog name, verified with sha256', async () => {
    const dir = await tempDir();
    const { deps, calls } = api();
    const progress: number[] = [];
    const r = await downloadOfflineMap(
      dl(dir + '/', { country: 'NLD' }),
      { onProgress: (b) => progress.push(b) },
      deps
    );
    if (isErrorResponse(r)) throw new Error(r.error);
    const target = join(dir, 'NetherlandsOSM_7_546.cmap');
    expect(r).toMatchObject({
      path: target,
      bytes: NL_BYTES.length,
      mapVersion: '7.546',
      capability: 15,
      catalog: 'account',
      file: 'NetherlandsOSM_7_546.cmap',
      contentId: 553648134,
      country: 'Netherlands',
      resumedFrom: 0,
      verified: 'sha256',
    });
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
    expect(r.note).not.toContain('Only the size');
    expect(progress.at(-1)).toBe(NL_BYTES.length);
    const download = calls.find((c) => c.url.pathname.endsWith('/download'));
    expect(download?.url.searchParams.get('download')).toBe('NetherlandsOSM_7_546.cmap');
    expect(download?.url.searchParams.get('map_version')).toBe('7.546');
    expect(download?.headers.Range).toBeUndefined();
  });

  it('downloads the basemap into an existing folder, and a state map to a file name, md5 or size checked', async () => {
    const dir = await tempDir();
    const { deps, calls } = api();
    const base = await downloadOfflineMap(dl(dir, { file: 'basemap', standardCatalog: true }), {}, deps);
    expect(!isErrorResponse(base) && base).toMatchObject({ path: join(dir, 'WM_7_546.map'), verified: 'sha256' });
    expect(!isErrorResponse(base) && base).not.toHaveProperty('contentId');
    expect(calls.at(-1)?.url.searchParams.get('map_type')).toBe('standard');

    const nsw = await downloadOfflineMap(dl(join(dir, 'sub', 'nsw.map'), { contentId: 1001 }), {}, deps);
    expect(!isErrorResponse(nsw) && nsw).toMatchObject({ verified: 'md5', state: 'New South Wales' });
    expect(await readFile(join(dir, 'sub', 'nsw.map'))).toEqual(Buffer.from(NSW_BYTES));

    const vic = await downloadOfflineMap(dl(join(dir, 'vic.map'), { country: 'AUS', state: 'Victoria' }), {}, deps);
    expect(!isErrorResponse(vic) && vic.verified).toBe('size');
    expect(!isErrorResponse(vic) && vic.note).toMatch(/^Only the size of this file was checked: /);
    expect(await readFile(join(dir, 'vic.map'))).toEqual(Buffer.from(VIC_BYTES));
  });

  it('downloads into a files folder on a network share, where its own resolved path reads as a network path', async (context) => {
    // Only on Windows can the files folder be a share: set through the environment, it is made
    // an absolute path the system's own way, and elsewhere two leading slashes are then one, a
    // local folder. The rule itself is tested on every system in local-paths.test.ts.
    if (process.platform !== 'win32') return context.skip();
    // A share of this computer, so that the test reaches no other machine.
    const dir = await tempDir();
    const share = asLocalShare(dir);
    if (share === undefined) return context.skip();
    const saved = process.env.MAGICLANE_FILES_DIR;
    process.env.MAGICLANE_FILES_DIR = share;
    try {
      const { deps } = api();
      // A relative path, a folder to put the file in, and a full path into the share.
      const byName = await asWindows(() =>
        downloadOfflineMap(dl(join('maps', 'nl.cmap'), { country: 'NLD' }), {}, deps)
      );
      if (isErrorResponse(byName)) throw new Error(byName.error);
      expect(byName.verified).toBe('sha256');
      const intoFolder = await asWindows(() =>
        downloadOfflineMap(dl(`${share}${sep}maps${sep}`, { file: 'basemap', standardCatalog: true }), {}, deps)
      );
      if (isErrorResponse(intoFolder)) throw new Error(intoFolder.error);
      expect(await readFile(join(dir, 'maps', 'WM_7_546.map'))).toBeInstanceOf(Buffer);
      // Another machine is still refused, as outside the folder.
      const other = await asWindows(() =>
        downloadOfflineMap(dl('\\\\other\\share\\nl.cmap', { country: 'NLD' }), {}, deps)
      );
      expect(isErrorResponse(other) && other.error).toContain(`is outside ${share}, the only folder`);
    } finally {
      if (saved === undefined) delete process.env.MAGICLANE_FILES_DIR;
      else process.env.MAGICLANE_FILES_DIR = saved;
    }
  });

  it('refuses a network or device path on Windows, before anything is asked of the API', async () => {
    for (const path of ['\\\\server\\share\\maps\\', '//server/share/nl.cmap', '\\\\?\\C:\\maps\\nl.cmap']) {
      const { deps, calls } = api();
      const r = await asWindows(() => downloadOfflineMap(dl(path, { country: 'NLD' }), {}, deps));
      expect(isErrorResponse(r) && r, path).toMatchObject({ code: 'validation', status_code: 400 });
      expect(isErrorResponse(r) && r.error, path).toContain('is a network or device path');
      expect(calls, path).toEqual([]);
    }
  });

  it('elsewhere than on Windows refuses a folder ended with a backslash, before the API is asked', async () => {
    const dir = await tempDir();
    for (const platform of ['linux', 'darwin'] as const) {
      const path = join(dir, 'maps') + '\\';
      const { deps, calls } = api();
      const r = await downloadOfflineMap(dl(path, { file: 'basemap' }), { platform }, deps);
      expect(isErrorResponse(r) && r, platform).toMatchObject({ code: 'validation', status_code: 400 });
      expect(isErrorResponse(r) && r.error, platform).toBe(
        `"${path}" ends in a backslash, which is not a folder separator on this system. End a folder with /.`
      );
      expect(calls, platform).toEqual([]);
    }
    // Nothing was made, under either name.
    expect(existsSync(join(dir, 'maps'))).toBe(false);
    expect(existsSync(join(dir, 'maps') + '\\')).toBe(false);
  });

  it('refuses a path from a home folder by ~, before anything is asked of the API', async () => {
    const { deps, calls } = api();
    const r = await downloadOfflineMap(dl('~/maps/', { file: 'basemap' }), {}, deps);
    expect(isErrorResponse(r) && r.error).toContain('~ does not stand for a home folder');
    expect(calls).toEqual([]);
  });

  describe('with a files folder, never writes out of it through a link', () => {
    let base: string;
    let files: string;
    let saved: string | undefined;

    beforeEach(async () => {
      base = await tempDir();
      files = join(base, 'files');
      await mkdir(files);
      await mkdir(join(base, 'outside'));
      saved = process.env.MAGICLANE_FILES_DIR;
      process.env.MAGICLANE_FILES_DIR = files;
    });

    afterEach(async () => {
      if (saved === undefined) delete process.env.MAGICLANE_FILES_DIR;
      else process.env.MAGICLANE_FILES_DIR = saved;
      await rm(base, { recursive: true, force: true });
    });

    /** The fake API, which runs `meanwhile` when the catalog is asked for, as another call or program would. */
    const apiThat = (meanwhile: () => Promise<void>) => {
      const fake = api();
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes(OFFLINE_MAPS_API.ROUTES.FILE_LIST)) await meanwhile();
        return fake.fetchImpl(input, init);
      }) as typeof fetch;
      return { calls: fake.calls, deps: { ...fake.deps, fetchImpl } };
    };

    it('refuses a link that leads nowhere yet, before the catalog is read', async (context) => {
      // It leads out of the folder once `stage` is made, as a style saved to stage/x.json would
      // make it while the catalog is read. Windows makes no such link without an administrator.
      if (process.platform === 'win32') return context.skip();
      await symlink('stage/../../outside', join(files, 'maps'));
      const { deps, calls } = apiThat(() => mkdir(join(files, 'stage')).then(() => undefined));
      const r = await downloadOfflineMap(dl('maps/', { country: 'NLD', overwrite: true }), {}, deps);
      expect(isErrorResponse(r) && r).toMatchObject({ code: 'validation', status_code: 400 });
      expect(isErrorResponse(r) && r.error).toBe(
        `"maps/" was not used: ${join(files, 'maps')} is a link to something that is not there. Use another path.`
      );
      expect(calls).toEqual([]);
      expect(await readdir(join(base, 'outside'))).toEqual([]);
    });

    it('refuses a link put on the way while the catalog is read, before anything is downloaded', async () => {
      // A junction: the one kind of folder link Windows lets any user make.
      const { deps, calls } = apiThat(() => symlink(join(base, 'outside'), join(files, 'maps'), 'junction'));
      const r = await downloadOfflineMap(dl('maps/', { country: 'NLD' }), {}, deps);
      expect(isErrorResponse(r) && r).toMatchObject({ code: 'validation', status_code: 400 });
      expect(isErrorResponse(r) && r.error).toContain(
        `${join(files, 'maps', 'NetherlandsOSM_7_546.cmap')} now leads out of ${files} through a link on the way`
      );
      expect(downloaded(calls)).toBe(false);
      expect(await readdir(join(base, 'outside'))).toEqual([]);
    });
  });

  it('refuses an existing file unless overwrite, before downloading anything', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await writeFile(target, 'mine');
    const { deps, calls } = api();
    const refused = await downloadOfflineMap(dl(target, { contentId: 553648134 }), {}, deps);
    expect(isErrorResponse(refused) && refused).toMatchObject({ code: 'validation', status_code: 400 });
    expect(isErrorResponse(refused) && refused.error).toContain('already exists and was not replaced');
    expect(downloaded(calls)).toBe(false);
    expect(await readFile(target, 'utf-8')).toBe('mine');

    const replaced = await downloadOfflineMap(dl(target, { contentId: 553648134, overwrite: true }), {}, deps);
    expect(!isErrorResponse(replaced) && replaced.bytes).toBe(NL_BYTES.length);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('refuses a path that plainly cannot be written, before downloading anything', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'file'), 'x');
    const { deps, calls } = api();
    const under = await downloadOfflineMap(dl(join(dir, 'file', 'sub', 'nl.cmap'), { country: 'NLD' }), {}, deps);
    expect(isErrorResponse(under) && under.error).toMatch(
      /cannot be created: .* is not a folder this server can write/
    );

    // A folder in the place of the file, which no overwrite replaces.
    await mkdir(join(dir, 'maps', 'NetherlandsOSM_7_546.cmap'), { recursive: true });
    const folder = await downloadOfflineMap(dl(join(dir, 'maps'), { country: 'NLD', overwrite: true }), {}, deps);
    expect(isErrorResponse(folder) && folder.error).toContain('is not a file');
    expect(downloaded(calls)).toBe(false);
  });

  it('writes beside the partial file which catalog file it holds, and resumes it with a Range request', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40);
    expect(JSON.parse(await readFile(target + '.part.json', 'utf-8'))).toEqual({
      partialOf: 'download_offline_map',
      file: 'NetherlandsOSM_7_546.cmap',
      mapVersion: '7.546',
      catalog: 'account',
      size: NL_BYTES.length,
      sha256: CATALOG.map_url[0].sha256?.toLowerCase(),
      md5: CATALOG.map_url[0].md5,
      crc32: '50abc957',
    });

    const { deps, calls } = api();
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    expect(!isErrorResponse(r) && r.resumedFrom).toBe(40);
    expect(calls.at(-1)?.headers.Range).toBe('bytes=40-');
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
  });

  it('only verifies a partial file that is already complete', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40);
    await writeFile(target + '.part', NL_BYTES);
    const { deps, calls } = api();
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    expect(!isErrorResponse(r) && r.resumedFrom).toBe(NL_BYTES.length);
    expect(downloaded(calls)).toBe(false);
  });

  it('starts over when its partial file is larger than the map', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40);
    await writeFile(target + '.part', new Uint8Array(NL_BYTES.length + 5));
    const { deps, calls } = api();
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    expect(!isErrorResponse(r) && r.resumedFrom).toBe(0);
    expect(calls.at(-1)?.headers.Range).toBeUndefined();
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('starts over when the server ignores the range or cannot satisfy it', async () => {
    for (const download of [{ ignoreRange: true }, { rangeNotSatisfiable: true }, { noContentRange: true }]) {
      clearCatalogCache();
      const dir = await tempDir();
      const target = join(dir, 'nl.cmap');
      await startedDownload(target, 30);
      const { deps } = api({ download });
      const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
      expect(!isErrorResponse(r) && r.verified).toBe('sha256');
      expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    }
  });

  it('does not continue its partial file when the server now has a file of another size', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40);
    const { deps, calls } = api({ download: { replaceWith: new Uint8Array(NL_BYTES.length + 3) } });
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    // Asked for the rest, answered with a range of a longer file, so asked again for all of it.
    expect(calls.filter((c) => c.url.pathname.endsWith('/download')).map((c) => c.headers.Range)).toEqual([
      'bytes=40-',
      undefined,
    ]);
    expect(isErrorResponse(r) && r.code).toBe('integrity');
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
  });

  it('starts over its partial file of another map version, never joining the two', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40, { catalog: { ...CATALOG, map_version: '7.545' } }, { mapVersion: '7.545' });
    expect(JSON.parse(await readFile(target + '.part.json', 'utf-8'))).toMatchObject({ mapVersion: '7.545' });

    const { deps, calls } = api();
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    expect(!isErrorResponse(r) && r).toMatchObject({ resumedFrom: 0, mapVersion: '7.546', verified: 'sha256' });
    expect(calls.at(-1)?.headers.Range).toBeUndefined();
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('starts over its partial file without emptying another name of it, such as a finished map', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    // The tool's own partial file and info file, of another map version.
    await startedDownload(target, 40, { catalog: { ...CATALOG, map_version: '7.545' } }, { mapVersion: '7.545' });
    // The partial file is still a second name of a finished map, and the info file has one too.
    await writeFile(target, 'finished map');
    await rm(target + '.part');
    await link(target, target + '.part');
    const infoCopy = join(dir, 'kept-info.json');
    await link(target + '.part.json', infoCopy);
    const info = await readFile(infoCopy, 'utf-8');

    // An overwrite download of the current version, whose connection ends after 20 bytes.
    const cut = await downloadOfflineMap(
      dl(target, { country: 'NLD', overwrite: true }),
      {},
      api({ download: { cutAfter: 20 } }).deps
    );
    expect(isErrorResponse(cut) && cut.code).toBe('network');
    // Neither other name was emptied or written through.
    expect(await readFile(target, 'utf-8')).toBe('finished map');
    expect(await readFile(infoCopy, 'utf-8')).toBe(info);
    expect((await stat(target + '.part')).size).toBe(20);
    expect((await stat(target + '.part')).nlink).toBe(1);
    expect(JSON.parse(await readFile(target + '.part.json', 'utf-8'))).toMatchObject({ mapVersion: '7.546' });

    // The new partial file is the tool's own: the next call continues it.
    const done = await downloadOfflineMap(dl(target, { country: 'NLD', overwrite: true }), {}, api().deps);
    expect(!isErrorResponse(done) && done.resumedFrom).toBe(20);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('starts over its partial file when another program removed it while the API answered', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40, { catalog: { ...CATALOG, map_version: '7.545' } }, { mapVersion: '7.545' });
    const fake = api();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/download')) await rm(target + '.part');
      return fake.fetchImpl(input, init);
    }) as typeof fetch;
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, { ...fake.deps, fetchImpl });
    expect(!isErrorResponse(r) && r).toMatchObject({ resumedFrom: 0, verified: 'sha256' });
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('makes the partial file again when only its info file is left', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await startedDownload(target, 40);
    await rm(target + '.part');
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps);
    expect(!isErrorResponse(r) && r.resumedFrom).toBe(0);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('leaves a .part file it did not write as it is, whatever overwrite says', async () => {
    const dir = await tempDir();
    const target = join(dir, 'vic.map');
    // Shorter and longer than the map: the first was once continued, the second emptied.
    for (const theirs of ['mine', 'm'.repeat(VIC_BYTES.length + 100)]) {
      await writeFile(target + '.part', theirs);
      for (const overwrite of [false, true]) {
        const { deps, calls } = api();
        const r = await downloadOfflineMap(dl(target, { country: 'AUS', state: 'Victoria', overwrite }), {}, deps);
        expect(isErrorResponse(r) && r).toMatchObject({ code: 'validation', status_code: 400 });
        expect(isErrorResponse(r) && r.error).toMatch(
          /vic\.map\.part is in the way: .* Remove it, or give another path/
        );
        expect(downloaded(calls)).toBe(false);
        expect(await readFile(target + '.part', 'utf-8')).toBe(theirs);
        expect(existsSync(target)).toBe(false);
      }
    }
  });

  it('refuses a folder under the partial name, and anything under the info name that is not its own', async () => {
    const big = JSON.stringify({ partialOf: 'download_offline_map', pad: 'x'.repeat(5000) });
    const strangers: [string, (path: string) => Promise<unknown>][] = [
      ['text', (path) => writeFile(path, 'not JSON')],
      ['null', (path) => writeFile(path, 'null')],
      ['other JSON', (path) => writeFile(path, '{"name":"mine"}')],
      ['a folder', (path) => mkdir(path)],
      ['too large to be its own', (path) => writeFile(path, big)],
    ];
    for (const [what, make] of strangers) {
      const dir = await tempDir();
      const target = join(dir, 'nl.cmap');
      await make(target + '.part.json');
      const { deps, calls } = api();
      const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
      expect(isErrorResponse(r) && r.error, what).toMatch(/nl\.cmap\.part\.json is in the way/);
      expect(downloaded(calls), what).toBe(false);
    }

    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    await mkdir(target + '.part');
    const r = await downloadOfflineMap(dl(target, { country: 'NLD', overwrite: true }), {}, api().deps);
    expect(isErrorResponse(r) && r.error).toMatch(/nl\.cmap\.part is in the way/);
  });

  it('takes an info file for its own only when it is, to the byte, what the tool writes', async () => {
    // What the tool itself writes for this map.
    const source = join(await tempDir(), 'nl.cmap');
    await startedDownload(source, 40);
    const text = await readFile(source + '.part.json', 'utf-8');
    const own = JSON.parse(text) as Record<string, unknown>;
    const pretty = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
    expect(pretty(own)).toBe(text);

    const forged: [string, string][] = [
      // A style saved under this name could carry the marker beside its own sections.
      ['one more field', pretty({ ...own, layers_section: [] })],
      ['another layout', JSON.stringify(own)],
      ['another order', pretty(Object.fromEntries(Object.entries(own).reverse()))],
      ['a file that is no text', pretty({ ...own, file: 5 })],
      ['a version that is no text', pretty({ ...own, mapVersion: 7.546 })],
      ['a catalog that is no text', pretty({ ...own, catalog: null })],
      ['a size that is no number', pretty({ ...own, size: '112' })],
      ['a checksum that is no text', pretty({ ...own, sha256: 1 })],
      ['a list', pretty([own])],
      ['a number', '5\n'],
      ['the marker alone', pretty({ partialOf: 'download_offline_map' })],
    ];
    for (const [what, content] of forged) {
      clearCatalogCache();
      const target = join(await tempDir(), 'nl.cmap');
      await writeFile(target + '.part.json', content);
      await writeFile(target + '.part', 'theirs');
      const { deps, calls } = api();
      const r = await downloadOfflineMap(dl(target, { country: 'NLD', overwrite: true }), {}, deps);
      expect(isErrorResponse(r) && r.error, what).toMatch(/nl\.cmap\.part\.json is in the way/);
      expect(downloaded(calls), what).toBe(false);
      // The file beside it is neither emptied nor written over.
      expect(await readFile(target + '.part', 'utf-8'), what).toBe('theirs');
      expect(await readFile(target + '.part.json', 'utf-8'), what).toBe(content);
    }

    // The tool's own text, copied to another place, is its own there too: that is all a file can show.
    const target = join(await tempDir(), 'nl.cmap');
    await writeFile(target + '.part.json', text);
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps);
    expect(!isErrorResponse(r) && r.verified).toBe('sha256');
  });

  it('keeps a file that appears under the partial name while the API answers', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const fake = api();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/download')) await writeFile(target + '.part', 'theirs');
      return fake.fetchImpl(input, init);
    }) as typeof fetch;
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, { ...fake.deps, fetchImpl });
    expect(isErrorResponse(r) && r).toMatchObject({ code: 'validation', status_code: 500 });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not write .*nl\.cmap\.part: /);
    expect(await readFile(target + '.part', 'utf-8')).toBe('theirs');
    expect(existsSync(target + '.part.json')).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it('removes its empty partial file when the info file cannot be written', async () => {
    const dir = await tempDir();
    const target = join(dir, 'sub', 'nl.cmap');
    const fake = api();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/download')) await mkdir(target + '.part.json', { recursive: true });
      return fake.fetchImpl(input, init);
    }) as typeof fetch;
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, { ...fake.deps, fetchImpl });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not write .*nl\.cmap\.part: /);
    expect(existsSync(target + '.part')).toBe(false);
  });

  it('deletes a file that fails its checksum or size', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const wrong = new Uint8Array(NL_BYTES.length).fill(65);
    const bad = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      {},
      api({ download: { replaceWith: wrong } }).deps
    );
    expect(isErrorResponse(bad) && bad).toMatchObject({ code: 'integrity', status_code: 502 });
    expect(isErrorResponse(bad) && bad.error).toContain('sha256 differs');
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it('stops a body that goes past the size the catalog lists, and deletes what it wrote', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    // A thousand times the map: before, all of it was written and only then refused.
    const huge = new Uint8Array(NL_BYTES.length * 1000);
    let lastSeen = 0;
    const big = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      { onProgress: (bytes) => (lastSeen = bytes) },
      api({ download: { replaceWith: huge } }).deps
    );
    expect(isErrorResponse(big) && big).toMatchObject({ code: 'integrity', status_code: 502 });
    expect(isErrorResponse(big) && big.error).toContain(
      `does not match the catalog (more than the ${NL_BYTES.length} bytes it lists for the file arrived); it was deleted`
    );
    // Nothing past the size was written, and nothing is left behind.
    expect(lastSeen).toBe(0);
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
    expect(existsSync(target)).toBe(false);

    // A partial file of its own that such a body would continue is deleted too.
    clearCatalogCache();
    await startedDownload(target, 40);
    const tail = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      {},
      api({ download: { replaceWith: huge, ignoreRange: true } }).deps
    );
    expect(isErrorResponse(tail) && tail.code).toBe('integrity');
    expect(existsSync(target + '.part')).toBe(false);
  });

  it('writes nothing of a body announced with another length than the file has', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    for (const announced of [NL_BYTES.length * 1000, NL_BYTES.length - 1]) {
      clearCatalogCache();
      const { deps, calls } = api({ download: { headers: { 'content-length': String(announced) } } });
      const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
      expect(downloaded(calls)).toBe(true);
      expect(isErrorResponse(r) && r).toMatchObject({ code: 'integrity', status_code: 502 });
      expect(isErrorResponse(r) && r.error).toContain(
        `the server announces ${announced} bytes where ${NL_BYTES.length} were to come`
      );
      expect(isErrorResponse(r) && r.error).toContain('; nothing of it was written. Call download_offline_map again');
      expect(existsSync(target + '.part')).toBe(false);
      expect(existsSync(target + '.part.json')).toBe(false);
    }

    // Files that appear under the partial file's names after the call looked are somebody
    // else's: refusing the body deletes nothing the call did not find as its own or write.
    clearCatalogCache();
    const { deps, calls } = api({ download: { headers: { 'content-length': '1' } } });
    const appearing = (async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).includes('/download')) {
        await writeFile(target + '.part', 'not a map');
        await writeFile(target + '.part.json', '{"mine":true}');
      }
      return deps.fetchImpl(...args);
    }) as typeof fetch;
    const kept = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, { ...deps, fetchImpl: appearing });
    expect(downloaded(calls)).toBe(true);
    expect(isErrorResponse(kept) && kept).toMatchObject({ code: 'integrity', status_code: 502 });
    expect(isErrorResponse(kept) && kept.error).toContain('; nothing of it was written.');
    expect(await readFile(target + '.part', 'utf-8')).toBe('not a map');
    expect(await readFile(target + '.part.json', 'utf-8')).toBe('{"mine":true}');
    // The tool's own partial file, found when the call looked, is still deleted with its info file.
    const own = join(await tempDir(), 'nl.cmap');
    await startedDownload(own, 4);
    clearCatalogCache();
    const again = await downloadOfflineMap(
      dl(own, { country: 'NLD' }),
      {},
      // The server sends the whole file again, announced with a length that is not the file's.
      api({ download: { ignoreRange: true, headers: { 'content-length': '1' } } }).deps
    );
    expect(isErrorResponse(again) && again.error).toContain('; it was deleted. Call download_offline_map again');
    expect(existsSync(own + '.part')).toBe(false);
    expect(existsSync(own + '.part.json')).toBe(false);

    // A length that says nothing of the file is not judged: one that is no number, or that of a packed body.
    const harmless: Record<string, string>[] = [
      { 'content-length': 'many' },
      { 'content-length': '-5' },
      { 'content-length': '7', 'content-encoding': 'gzip' },
      { 'content-length': String(NL_BYTES.length) },
    ];
    for (const headers of harmless) {
      clearCatalogCache();
      const fresh = join(await tempDir(), 'nl.cmap');
      const r = await downloadOfflineMap(dl(fresh, { country: 'NLD' }), {}, api({ download: { headers } }).deps);
      expect(!isErrorResponse(r) && r.verified, JSON.stringify(headers)).toBe('sha256');
    }
  });

  it('refuses a partial file that grew past the size while it was written, as when two downloads share it', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    let added = false;
    const r = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      {
        // Another writer adds to the partial file once the whole map is in it.
        onProgress: (bytes, total) => {
          if (bytes === total && !added) {
            added = true;
            appendFileSync(target + '.part', 'xyz');
          }
        },
      },
      api().deps
    );
    expect(isErrorResponse(r) && r.code).toBe('integrity');
    expect(isErrorResponse(r) && r.error).toContain(`${NL_BYTES.length + 3} bytes instead of ${NL_BYTES.length}`);
    expect(existsSync(target + '.part')).toBe(false);
  });

  it('refuses a second download to the same target while the first is running, and takes one after it', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    // Two calls at once, as a client sends them: one downloads, the other is told why it does not.
    const both = await Promise.all([
      downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps),
      downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps),
    ]);
    // Which of the two gets to the target first is for the file system to say.
    const done = both.filter((r) => !isErrorResponse(r));
    const refused = both.filter((r) => isErrorResponse(r));
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ verified: 'sha256', resumedFrom: 0 });
    expect(refused).toEqual([
      {
        error: `Another download_offline_map call is downloading to ${target} now. Wait for it to end, or give another path.`,
        status_code: 409,
        code: 'validation',
      },
    ]);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    expect(existsSync(target + '.part')).toBe(false);
    // Another target at the same time is another download.
    const [a, b] = await Promise.all([
      downloadOfflineMap(dl(join(dir, 'a.cmap'), { country: 'NLD' }), {}, api().deps),
      downloadOfflineMap(dl(join(dir, 'b.cmap'), { country: 'NLD' }), {}, api().deps),
    ]);
    expect(isErrorResponse(a) || isErrorResponse(b)).toBe(false);
    // The target is free again once a download has ended, whether it worked or not.
    const again = await downloadOfflineMap(dl(target, { country: 'NLD', overwrite: true }), {}, api().deps);
    expect(!isErrorResponse(again) && again.verified).toBe('sha256');
    const cut = await downloadOfflineMap(
      dl(join(dir, 'c.cmap'), { country: 'NLD' }),
      {},
      api({ download: { cutAfter: 5 } }).deps
    );
    expect(isErrorResponse(cut) && cut.code).toBe('network');
    const resumed = await downloadOfflineMap(dl(join(dir, 'c.cmap'), { country: 'NLD' }), {}, api().deps);
    expect(!isErrorResponse(resumed) && resumed.resumedFrom).toBe(5);
  });

  it('takes two spellings of one target as one target, and never writes a file named like an unfinished download', async () => {
    const dir = await tempDir();
    // Another case of the name is the same file where the file system ignores case (Windows,
    // macOS): one of the two calls downloads. Elsewhere they are two files, and both download.
    const sameFile = process.platform === 'win32' || process.platform === 'darwin';
    const both = await Promise.all([
      downloadOfflineMap(dl(join(dir, 'nl.cmap'), { country: 'NLD' }), {}, api().deps),
      downloadOfflineMap(dl(join(dir, 'NL.cmap'), { country: 'NLD' }), {}, api().deps),
    ]);
    expect(both.filter((r) => !isErrorResponse(r))).toHaveLength(sameFile ? 1 : 2);
    for (const refused of both.filter((r) => isErrorResponse(r))) {
      expect(refused.error).toMatch(/^Another download_offline_map call is downloading to /);
    }

    // A target with the name of a partial file or of its info file, which a later download would continue.
    for (const name of ['other.cmap.part', 'other.cmap.part.json', 'OTHER.CMAP.PART']) {
      const r = await downloadOfflineMap(dl(join(dir, name), { country: 'NLD', overwrite: true }), {}, api().deps);
      expect(isErrorResponse(r) && r.error, name).toContain(
        'has the name of an unfinished map download (.part or .part.json), which only download_offline_map writes.'
      );
      expect(existsSync(join(dir, name)), name).toBe(false);
    }
  });

  it('says that the partial file is gone when another program removes it, not that the network failed', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    let removed = false;
    const r = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      {
        // Another program takes the partial file away once the whole map is in it.
        onProgress: (bytes, total) => {
          if (bytes === total && !removed) {
            removed = true;
            rmSync(target + '.part');
          }
        },
      },
      api().deps
    );
    if (!isErrorResponse(r)) throw new Error('expected an error');
    expect(r).toMatchObject({ code: 'validation', status_code: 500 });
    expect(r.error).toMatch(
      /\.part could not be read after the download wrote to it \(.*ENOENT.*\): another program moved or removed it\. Call download_offline_map again/
    );
    expect(r.error).not.toMatch(/Offline Maps API could not be reached/);
  });

  it('keeps a partial file when the connection ends early, and resumes it', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const cut = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api({ download: { cutAfter: 50 } }).deps);
    expect(isErrorResponse(cut) && cut).toMatchObject({ code: 'network', status_code: 503 });
    expect(isErrorResponse(cut) && cut.error).toContain('ended before the whole file arrived');
    expect((await stat(target + '.part')).size).toBe(50);
    const done = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps);
    expect(!isErrorResponse(done) && done.resumedFrom).toBe(50);
  });

  it('treats an answer without a body as a connection that ended early', async () => {
    const dir = await tempDir();
    const r = await downloadOfflineMap(
      dl(join(dir, 'nl.cmap'), { country: 'NLD' }),
      {},
      api({ download: { nullBody: true } }).deps
    );
    expect(isErrorResponse(r) && r.error).toContain('ended before the whole file arrived');
  });

  it('reports progress at most every two seconds, and always at the end', async () => {
    const dir = await tempDir();
    const progress: number[] = [];
    const r = await downloadOfflineMap(
      dl(join(dir, 'nl.cmap'), { country: 'NLD' }),
      { onProgress: (b) => progress.push(b), now: () => 0 },
      api().deps
    );
    expect(isErrorResponse(r)).toBe(false);
    expect(progress).toEqual([NL_BYTES.length]);
  });

  it('reports a body that breaks off as a connection that ended early, and resumes what arrived', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const { deps, calls } = api({ download: { failBody: new Error('ECONNRESET') } });
    const r = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, deps);
    if (!isErrorResponse(r)) throw new Error('expected an error');
    const kept = (await stat(target + '.part')).size;
    expect(kept).toBeGreaterThan(0);
    expect(r).toMatchObject({ code: 'network', status_code: 503 });
    expect(r.error).toMatch(/^The connection ended before the whole file arrived\. The [\d.]+ MB received so far /);
    expect(r.error).toMatch(
      /are kept in .*nl\.cmap\.part; call download_offline_map again with the same arguments to resume\.$/
    );
    expect(r.error).not.toContain('could not be reached');
    // The request it was is named, as it was before.
    const sent = calls.find((c) => c.url.pathname.endsWith('/download'));
    expect(r.request_id).toBeDefined();
    expect(r.request_id).toBe(sent?.headers['X-Request-Id']);

    const done = await downloadOfflineMap(dl(target, { country: 'NLD' }), {}, api().deps);
    expect(!isErrorResponse(done) && done.resumedFrom).toBe(kept);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
  });

  it('reports an error answer whose body cannot be read as the API not reached', async () => {
    const dir = await tempDir();
    const fake = api();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes('/download')) return fake.fetchImpl(input, init);
      const broken = new ReadableStream({ start: (controller) => controller.error(new Error('ECONNRESET')) });
      return new Response(broken, { status: 500 });
    }) as typeof fetch;
    const r = await downloadOfflineMap(dl(join(dir, 'nl.cmap'), { country: 'NLD' }), {}, { ...fake.deps, fetchImpl });
    expect(isErrorResponse(r) && r).toMatchObject({ code: 'network', request_id: expect.any(String) });
    expect(isErrorResponse(r) && r.error).toMatch(
      /^Could not download the map: The Offline Maps API could not be reached/
    );
  });

  it('stops a stalled download and keeps the partial file', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const r = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      { idleTimeoutMs: 30 },
      api({ download: { stallAfterFirstChunk: true } }).deps
    );
    expect(isErrorResponse(r) && r).toMatchObject({ code: 'timeout', status_code: 408 });
    expect(isErrorResponse(r) && r.error).toMatch(
      /^No data arrived for 0 s\. The 0 MB received so far are kept in .*nl\.cmap\.part/
    );
  });

  it('stops when the call is cancelled, during or before the transfer', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const controller = new AbortController();
    const during = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      { signal: controller.signal },
      api({ download: { stallAfterFirstChunk: true, onFirstChunk: () => controller.abort() } }).deps
    );
    expect(isErrorResponse(during) && during).toMatchObject({ code: 'cancelled', status_code: 499 });
    expect(isErrorResponse(during) && during.error).toContain(
      'call download_offline_map again with the same arguments'
    );

    const before = await downloadOfflineMap(
      dl(join(dir, 'other.cmap'), { country: 'NLD' }),
      { signal: AbortSignal.abort() },
      api({ download: { hang: true } }).deps
    );
    expect(isErrorResponse(before) && before.code).toBe('cancelled');
  });

  it('reports a request that stalls before any answer as a stall', async () => {
    const dir = await tempDir();
    const r = await downloadOfflineMap(
      dl(join(dir, 'nl.cmap'), { country: 'NLD' }),
      { idleTimeoutMs: 20 },
      api({ download: { hang: true } }).deps
    );
    expect(isErrorResponse(r) && r.code).toBe('timeout');
  });

  it('wraps an API refusal and a request that cannot be sent', async () => {
    const dir = await tempDir();
    const refused = await downloadOfflineMap(
      dl(join(dir, 'a'), { country: 'NLD' }),
      {},
      api({ download: { status: 400 } }).deps
    );
    expect(isErrorResponse(refused) && refused.error).toMatch(
      /^Could not download the map: The Offline Maps API refused/
    );
    const offline = await downloadOfflineMap(
      dl(join(dir, 'b'), { country: 'NLD' }),
      {},
      api({ download: { throws: new Error('ENOTFOUND') } }).deps
    );
    expect(isErrorResponse(offline) && offline.code).toBe('network');
  });

  it('returns catalog and selector failures', async () => {
    const dir = await tempDir();
    const noCreds = await downloadOfflineMap(dl(dir, { country: 'NLD' }), {}, { ...CREDS, apiKey: '' });
    expect(isErrorResponse(noCreds) && noCreds.code).toBe('config');
    const unknown = await downloadOfflineMap(dl(dir, { contentId: 7 }), {}, api().deps);
    expect(isErrorResponse(unknown) && unknown.code).toBe('not_found');
  });

  it('does not replace a file that appeared during the download', async () => {
    const dir = await tempDir();
    const target = join(dir, 'nl.cmap');
    const r = await downloadOfflineMap(
      dl(target, { country: 'NLD' }),
      {},
      api({ download: { onFirstChunk: () => void writeFile(target, 'theirs') } }).deps
    );
    expect(isErrorResponse(r) && r.status_code).toBe(409);
    expect(isErrorResponse(r) && r.error).toContain('appeared while the map was downloading and was not replaced');
    expect(await readFile(target, 'utf-8')).toBe('theirs');
    expect(await readFile(target + '.part')).toEqual(Buffer.from(NL_BYTES));

    // The verified download is put in place by the next call that may replace the file, without a new download.
    const { deps, calls } = api();
    const replaced = await downloadOfflineMap(dl(target, { country: 'NLD', overwrite: true }), {}, deps);
    expect(!isErrorResponse(replaced) && replaced.resumedFrom).toBe(NL_BYTES.length);
    expect(downloaded(calls)).toBe(false);
    expect(await readFile(target)).toEqual(Buffer.from(NL_BYTES));
    expect(existsSync(target + '.part')).toBe(false);
    expect(existsSync(target + '.part.json')).toBe(false);
  });
});
