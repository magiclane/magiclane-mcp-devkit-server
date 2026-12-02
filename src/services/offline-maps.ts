/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { link, lstat, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { OFFLINE_MAPS_API } from '../config/constants.js';
import type {
  DownloadOfflineMapParameters,
  ListMapVersionsParameters,
  ListOfflineMapsParameters,
} from '../schemas/offline-maps/offline-maps-parameters.js';
import type {
  ErrorResponse,
  OfflineMapCatalog,
  OfflineMapEntry,
  OfflineMapFile,
  OfflineMapVersions,
} from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import { createErrorResponse, newRequestId, wrapError } from '../utils/requests.js';
import { describeOfflineFailure, offlineFetch, offlineFetchError, offlineJson } from '../utils/offline-requests.js';
import type { OfflineDeps } from '../utils/offline-requests.js';
import { errorKind, errorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { resolveLocalPath, sameFileKey, writeTargetAt } from '../utils/local-paths.js';
import type { WriteTarget } from '../utils/local-paths.js';

/** A map capability: an integer level or "latest". */
export type Capability = number | 'latest';

const CONSISTENCY_NOTE =
  'Every map on a device must have the same map version as its basemap and come from the same catalog. When ' +
  'upgrading to a new version, download the new basemap first, then every regional map again.';

/** The catalog a request reads, as results name it. */
function catalogName(standardCatalog: boolean | undefined): 'standard' | 'account' {
  return standardCatalog ? 'standard' : 'account';
}

/** The query parameters every Offline Maps API request carries. */
function baseQuery(capability: Capability, standardCatalog: boolean | undefined): Record<string, string | undefined> {
  return { capability: String(capability), map_type: standardCatalog ? 'standard' : undefined };
}

/** Bytes as megabytes (MiB), to one decimal. */
function mb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** `list_offline_map_versions` result. */
export interface MapVersionsView {
  capability: number;
  catalog: 'standard' | 'account';
  /** The newest version; absent when there is none. */
  latest?: string;
  versions: string[];
  note: string;
}

/** Lists the map versions compatible with a capability, newest first (GET /offline_maps/versions). */
export async function listMapVersions(
  params: ListMapVersionsParameters,
  deps: OfflineDeps = {}
): Promise<MapVersionsView | ErrorResponse> {
  const res = await offlineJson<OfflineMapVersions>(
    OFFLINE_MAPS_API.ROUTES.VERSIONS,
    baseQuery(params.capability, params.standardCatalog),
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not list the map versions', res);
  const versions = Array.isArray(res.compatible_maps) ? res.compatible_maps : [];
  return {
    capability: res.capability,
    catalog: catalogName(params.standardCatalog),
    ...(versions.length > 0 ? { latest: versions[0] } : {}),
    versions,
    note:
      'Newest first. Use the latest version unless the device already has maps of an older one. ' + CONSISTENCY_NOTE,
  };
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

const catalogCache = new Map<string, { at: number; catalog: OfflineMapCatalog }>();

/** Empties the in-memory catalog cache (tests). */
export function clearCatalogCache(): void {
  catalogCache.clear();
}

/** How many catalogs the cache holds (tests). */
export function catalogCacheSize(): number {
  return catalogCache.size;
}

/**
 * Keeps a catalog read at `at`. Catalogs older than OFFLINE_MAPS_API.CATALOG_CACHE_MS are
 * dropped first, and at OFFLINE_MAPS_API.CATALOG_CACHE_MAX_ENTRIES the cache is emptied, so the
 * memory it takes stays bounded however many capabilities and version spellings are asked for.
 */
function keepCatalog(key: string, catalog: OfflineMapCatalog, at: number): void {
  for (const [old, entry] of catalogCache) {
    if (at - entry.at >= OFFLINE_MAPS_API.CATALOG_CACHE_MS) catalogCache.delete(old);
  }
  if (catalogCache.size >= OFFLINE_MAPS_API.CATALOG_CACHE_MAX_ENTRIES) catalogCache.clear();
  catalogCache.set(key, { at, catalog });
}

/** What identifies one catalog. */
export interface CatalogQuery {
  capability: Capability;
  mapVersion: string;
  standardCatalog?: boolean;
}

/** Whether a response body has the shape of a map catalog. */
function isCatalog(body: unknown): body is OfflineMapCatalog {
  const c = body as OfflineMapCatalog;
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray(c.map_url) &&
    typeof c.basemap_url === 'object' &&
    c.basemap_url !== null &&
    typeof c.map_version === 'string'
  );
}

/**
 * Reads the catalog of one map version (GET /offline_maps/file_list), kept in memory for up to
 * OFFLINE_MAPS_API.CATALOG_CACHE_MS so a download right after a listing does not fetch it again
 * ({@link keepCatalog}).
 */
export async function fetchCatalog(
  q: CatalogQuery,
  deps: OfflineDeps = {},
  now: () => number = Date.now
): Promise<OfflineMapCatalog | ErrorResponse> {
  const key = `${String(q.capability)}|${q.mapVersion}|${catalogName(q.standardCatalog)}`;
  const cached = catalogCache.get(key);
  if (cached && now() - cached.at < OFFLINE_MAPS_API.CATALOG_CACHE_MS) return cached.catalog;

  const res = await offlineJson<unknown>(
    OFFLINE_MAPS_API.ROUTES.FILE_LIST,
    { ...baseQuery(q.capability, q.standardCatalog), map_version: q.mapVersion },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not read the offline maps catalog', res);
  if (!isCatalog(res)) {
    return createErrorResponse('The Offline Maps API returned a catalog without basemap_url or map_url', 502, {
      code: 'non_json',
    });
  }
  keepCatalog(key, res, now());
  return res;
}

/** A map as list_offline_maps shows it. */
export interface OfflineMapView {
  contentId?: number;
  continent?: string;
  country?: string;
  countryIso?: string;
  state?: string;
  path: string;
  sizeBytes: number;
  sizeMB: number;
  crc32?: string;
  md5?: string;
  sha256?: string;
}

/** A catalog entry as the tools return it; checksums only when asked for. */
function toView(f: OfflineMapFile | OfflineMapEntry, checksums: boolean): OfflineMapView {
  const e = f as OfflineMapEntry;
  const view: OfflineMapView = {
    ...(e.content_id !== undefined ? { contentId: e.content_id } : {}),
    ...(e.continent ? { continent: e.continent } : {}),
    ...(e.country_name ? { country: e.country_name } : {}),
    ...(e.country_iso ? { countryIso: e.country_iso } : {}),
    ...(e.state ? { state: e.state } : {}),
    path: f.path,
    sizeBytes: f.size,
    sizeMB: mb(f.size),
  };
  if (checksums) {
    if (f.crc32) view.crc32 = f.crc32;
    if (f.md5) view.md5 = f.md5;
    if (f.sha256) view.sha256 = f.sha256;
  }
  return view;
}

/** Whether two texts are equal, ignoring case. */
const same = (a: string | undefined, b: string): boolean => (a ?? '').toLowerCase() === b.toLowerCase();

/** Whether a map is of the country, given as ISO code or name. */
function matchesCountry(e: OfflineMapEntry, country: string): boolean {
  return same(e.country_iso, country) || same(e.country_name, country);
}

/** `list_offline_maps` result. */
export interface OfflineMapListView {
  capability: number;
  mapVersion: string;
  isPatch: boolean;
  catalog: 'standard' | 'account';
  basemap: OfflineMapView;
  totalMaps: number;
  matched: number;
  /** Map count per continent, over the whole catalog. */
  continents: Record<string, number>;
  maps: OfflineMapView[];
  note: string;
}

/**
 * Lists and filters the catalog of one map version.
 *
 * @param options - `localFiles: false` over HTTP, where maps are not downloaded: the note then
 *   does not send the model to a tool that server does not have
 */
export async function listOfflineMaps(
  params: ListOfflineMapsParameters,
  deps: OfflineDeps = {},
  { localFiles = true }: { localFiles?: boolean } = {}
): Promise<OfflineMapListView | ErrorResponse> {
  const catalog = await fetchCatalog(params, deps);
  if (isErrorResponse(catalog)) return catalog;

  const continents: Record<string, number> = {};
  for (const e of catalog.map_url) {
    const name = e.continent ?? 'Other';
    continents[name] = (continents[name] ?? 0) + 1;
  }

  const q = params.query?.toLowerCase();
  const matched = catalog.map_url.filter(
    (e) =>
      (!params.continent || same(e.continent, params.continent)) &&
      (!params.country || matchesCountry(e, params.country)) &&
      (!params.state || same(e.state, params.state)) &&
      (!q || [e.country_name, e.country_iso, e.state, e.continent, e.path].some((v) => v?.toLowerCase().includes(q)))
  );
  const maps = matched.slice(0, params.limit).map((e) => toView(e, params.includeChecksums));

  let note =
    (localFiles
      ? 'Download with download_offline_map, giving this mapVersion and the map\'s path or contentId ("basemap" for ' +
        'the world basemap). '
      : "This server does not download map files; the local server does, with this mapVersion and the map's path " +
        'or contentId ("basemap" for the world basemap). ') + CONSISTENCY_NOTE;
  if (matched.length > maps.length) {
    note =
      `Showing ${maps.length} of ${matched.length} matching maps; narrow with continent, country, state or query, ` +
      'or raise limit. ' +
      note;
  }
  return {
    capability: catalog.capability,
    mapVersion: catalog.map_version,
    isPatch: catalog.is_patch === 1,
    catalog: catalogName(params.standardCatalog),
    basemap: toView(catalog.basemap_url, params.includeChecksums),
    totalMaps: catalog.map_url.length,
    matched: matched.length,
    continents,
    maps,
    note,
  };
}

// ---------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------

/** The catalog file a download selector names. */
export interface ResolvedFile {
  file: OfflineMapFile;
  entry?: OfflineMapEntry;
  /** The value sent as `download`. */
  selector: string;
}

/**
 * Finds the one catalog file named by exactly one of file / contentId / country (+ state); the
 * input schema guarantees that exactly one is given.
 */
export function resolveFile(
  catalog: OfflineMapCatalog,
  sel: Pick<DownloadOfflineMapParameters, 'file' | 'contentId' | 'country' | 'state'>
): ResolvedFile | ErrorResponse {
  const notFound = (what: string): ErrorResponse =>
    createErrorResponse(
      `Map version ${catalog.map_version} has no ${what}. Use list_offline_maps to find the map.`,
      404,
      { code: 'not_found' }
    );

  const { file, country, state } = sel;
  if (file !== undefined) {
    if (same(file, 'basemap') || same(file, catalog.basemap_url.path)) {
      return { file: catalog.basemap_url, selector: 'basemap' };
    }
    const entry = catalog.map_url.find((e) => e.path === file) ?? catalog.map_url.find((e) => same(e.path, file));
    return entry ? { file: entry, entry, selector: entry.path } : notFound(`file "${file}"`);
  }

  if (country === undefined) {
    const entry = catalog.map_url.find((e) => e.content_id === sel.contentId);
    return entry ? { file: entry, entry, selector: entry.path } : notFound(`map with contentId ${sel.contentId}`);
  }

  const inCountry = catalog.map_url.filter((e) => matchesCountry(e, country));
  const candidates = state ? inCountry.filter((e) => same(e.state, state)) : inCountry;
  if (candidates.length === 1) return { file: candidates[0], entry: candidates[0], selector: candidates[0].path };
  if (candidates.length === 0) {
    return notFound(state ? `map for state "${state}" of "${country}"` : `map for country "${country}"`);
  }
  const states = candidates.map((e) => e.state ?? e.path).slice(0, 30);
  return createErrorResponse(
    `"${country}" has ${candidates.length} map files in version ${catalog.map_version}; add state (one of: ` +
      `${states.join(', ')}${candidates.length > states.length ? ', …' : ''}) or give the file or contentId.`,
    400,
    { code: 'validation' }
  );
}

/** Hooks of a download besides the network ones. */
export interface DownloadOptions {
  /** Cancels the download (the client cancelled the tool call); the partial file is kept. */
  signal?: AbortSignal;
  /** Called with the bytes on disk and the total, at most every PROGRESS_INTERVAL_MS. */
  onProgress?: (bytes: number, total: number) => void;
  /** Stop when no bytes arrive for this long (tests use a short one). */
  idleTimeoutMs?: number;
  now?: () => number;
  /** The system the server runs on; an option so that tests check each system's rules anywhere. */
  platform?: NodeJS.Platform;
}

/** `download_offline_map` result. */
export interface OfflineDownloadResult {
  path: string;
  bytes: number;
  sizeMB: number;
  mapVersion: string;
  capability: number;
  catalog: 'standard' | 'account';
  file: string;
  contentId?: number;
  country?: string;
  state?: string;
  /** Bytes already on disk from an earlier, interrupted call. */
  resumedFrom: number;
  /** What the file was checked against. */
  verified: 'sha256' | 'md5' | 'size';
  note: string;
}

/** What is at `path`, a link seen as a link; undefined when nothing is there. */
function seen(path: string): Promise<Stats | undefined> {
  return lstat(path).catch(() => undefined);
}

/** Removes a file this tool wrote and no longer needs. One that cannot be removed is left: it harms nothing. */
async function discard(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch {
    // Left behind.
  }
}

/** The size of the partial file, which exists whenever this is asked. */
async function sizeOf(path: string): Promise<number> {
  return (await stat(path)).size;
}

/** Whether the path is an existing folder. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The hex checksum of a file, read as a stream. */
async function hashFile(path: string, algorithm: 'sha256' | 'md5'): Promise<string> {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Marks an info file as written by this tool. */
const PARTIAL_MARKER = 'download_offline_map';

/**
 * The text of the info file kept beside a partial file: which catalog file the partial file
 * holds. A partial file is continued only when its info file has exactly this text, so bytes
 * of another map, another version or another catalog are never joined to it.
 */
function partialInfo(catalog: OfflineMapCatalog, file: OfflineMapFile, standardCatalog: boolean | undefined): string {
  return infoText({
    file: file.path,
    mapVersion: catalog.map_version,
    catalog: catalogName(standardCatalog),
    size: file.size,
    sha256: file.sha256?.toLowerCase(),
    md5: file.md5?.toLowerCase(),
    crc32: file.crc32?.toLowerCase(),
  });
}

/** What an info file says of the catalog file its partial file holds. */
interface PartialInfo {
  file: string;
  mapVersion: string;
  catalog: string;
  size: number;
  sha256?: string;
  md5?: string;
  crc32?: string;
}

/** The one way an info file is written: these fields, in this order, and the marker first. */
function infoText(info: PartialInfo): string {
  const fields = {
    partialOf: PARTIAL_MARKER,
    file: info.file,
    mapVersion: info.mapVersion,
    catalog: info.catalog,
    size: info.size,
    sha256: info.sha256,
    md5: info.md5,
    crc32: info.crc32,
  };
  return JSON.stringify(fields, null, 2) + '\n';
}

/**
 * The text of an info file of this tool, for whatever map; undefined when the file is anything
 * else. The marker alone does not make a file this tool's: any JSON file can carry it, a style
 * that a tool call saved under this name among them, and the partial file beside an info file
 * of this tool is emptied and written over. So the file must be, to the byte, what
 * {@link infoText} writes for the fields it holds: no other field, order or layout.
 */
async function ownInfo(path: string): Promise<string | undefined> {
  let text: string;
  let value: unknown;
  try {
    text = await readFile(path, 'utf-8');
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const info = value as Partial<Record<keyof PartialInfo, unknown>>;
  const digests = [info.sha256, info.md5, info.crc32];
  const typed =
    typeof info.file === 'string' &&
    typeof info.mapVersion === 'string' &&
    typeof info.catalog === 'string' &&
    typeof info.size === 'number' &&
    digests.every((digest) => digest === undefined || typeof digest === 'string');
  return typed && infoText(info as PartialInfo) === text ? text : undefined;
}

/** The partial file of a download and the info file beside it. */
interface PartialFiles {
  part: string;
  info: string;
  /** The info file's text for this download. */
  expected: string;
  partExists: boolean;
  infoExists: boolean;
  /** Bytes of this same catalog file already in the partial file; 0 to start from the beginning. */
  start: number;
}

/**
 * Looks at what an earlier call left beside the target, without changing anything.
 *
 * The partial file is this tool's only when the info file beside it says so. A file under
 * either name that this tool did not write is refused and left as it is, whatever `overwrite`
 * says: a download never empties, extends or removes somebody else's file. This tool's own
 * partial file is continued when it holds the same catalog file, and started again otherwise.
 */
async function inspectPartial(part: string, expected: string, size: number): Promise<PartialFiles | ErrorResponse> {
  const info = part + OFFLINE_MAPS_API.PARTIAL_INFO_SUFFIX;
  const inTheWay = (path: string): ErrorResponse =>
    createErrorResponse(
      `${path} is in the way: it is not a partial download that download_offline_map can continue, so it was ` +
        'left as it is. Remove it, or give another path.',
      400,
      { code: 'validation' }
    );

  // lstat: a link is seen as a link, so nothing is read or written through one.
  const partThere = await seen(part);
  const infoThere = await seen(info);
  let found: string | undefined;
  if (infoThere) {
    if (!infoThere.isFile() || infoThere.size > OFFLINE_MAPS_API.PARTIAL_INFO_MAX_BYTES) return inTheWay(info);
    found = await ownInfo(info);
    if (found === undefined) return inTheWay(info);
  }
  if (partThere && (!partThere.isFile() || found === undefined)) return inTheWay(part);

  const bytes = partThere?.size ?? 0;
  return {
    part,
    info,
    expected,
    partExists: partThere !== undefined,
    infoExists: infoThere !== undefined,
    start: found === expected && bytes <= size ? bytes : 0,
  };
}

/**
 * How to open one of this tool's files to write it from the start: `wx` for a new one, so a
 * file that appeared under the name since it was looked at is somebody else's and is kept, and
 * `w` to empty the tool's own in place. A file that has another name too (a hard link) would be
 * emptied under that name as well: a finished map that a leftover partial file still names,
 * for one. Such a file is removed instead, and made again with `wx`, so the other name keeps
 * what it holds. Any other is emptied in place: on Windows a file just removed can block a new
 * one under its name for a moment, while a virus scanner still holds it.
 *
 * @param path - The partial file or its info file
 * @param exists - Whether the call found the file there as this tool's own
 */
async function startFlag(path: string, exists: boolean): Promise<'w' | 'wx'> {
  if (!exists) return 'wx';
  if (((await seen(path))?.nlink ?? 1) <= 1) return 'w';
  await rm(path, { force: true });
  return 'wx';
}

/**
 * Opens the partial file for the next response body. Continuing, it appends. Otherwise the
 * file is created, or emptied when it is this tool's own ({@link startFlag}), and its info file
 * is written before any byte of the map goes in.
 */
async function openPartial(files: PartialFiles, append: boolean): Promise<FileHandle> {
  if (append) return open(files.part, 'a');
  await mkdir(dirname(files.part), { recursive: true });
  const handle = await open(files.part, await startFlag(files.part, files.partExists));
  try {
    await writeFile(files.info, files.expected, { flag: await startFlag(files.info, files.infoExists) });
  } catch (err) {
    // Without its info file the partial file could not be told from a stranger's: remove it, still empty.
    await handle.close();
    await rm(files.part, { force: true });
    throw err;
  }
  files.partExists = true;
  files.infoExists = true;
  return handle;
}

/**
 * Gives the verified partial file its final name. With `overwrite` the file there is replaced.
 * Without it the name must still be free: a hard link is made, which fails when the name is
 * taken, so a file that appeared while the map was downloading is never replaced. On a file
 * system without hard links the name is looked at, then the file is renamed.
 *
 * @returns "taken" when a file appeared under the final name; the partial file is then kept
 * @throws When the file system refuses the move
 */
async function putInPlace(part: string, target: WriteTarget): Promise<'done' | 'taken'> {
  if (target.flag === 'w') {
    await rename(part, target.abs);
    return 'done';
  }
  try {
    await link(part, target.abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST' || (await seen(target.abs))) return 'taken';
    await rename(part, target.abs);
    return 'done';
  }
  await discard(part);
  return 'done';
}

/** Why a transfer stopped early; `oversized`: more arrived than the catalog lists for the file. */
type Stop = 'cancelled' | 'idle' | 'oversized';

/**
 * The bytes a response says its body holds, or undefined when it does not say, or says it of a
 * packed body (`Content-Encoding`), whose length is not that of the file.
 */
function announcedLength(headers: Headers): number | undefined {
  const given = headers.get('content-length');
  if (given === null || headers.get('content-encoding') !== null) return undefined;
  const length = Number(given);
  return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

/**
 * The error for a download that is not the file the catalog lists. What this tool has of it,
 * the partial file and its info file, is deleted: none of it can be continued.
 *
 * Only a file this call found as the tool's own, or wrote itself, is deleted (`partExists`,
 * `infoExists`). A body can be refused before anything is written, and a file that has appeared
 * under either name since the call looked is somebody else's: it is left as it is.
 *
 * @param files - The partial file and its info file
 * @param what - How it differs, for the sentence
 */
async function notTheCatalogFile(files: PartialFiles, what: string): Promise<ErrorResponse> {
  const had = files.partExists || files.infoExists;
  if (files.partExists) await rm(files.part, { force: true });
  if (files.infoExists) await rm(files.info, { force: true });
  return createErrorResponse(
    `The downloaded file does not match the catalog (${what}); ${had ? 'it was deleted' : 'nothing of it was written'}. ` +
      'Call download_offline_map again to download it from the start.',
    502,
    { code: 'integrity' }
  );
}

/** A received chunk could not be written to the partial file: a problem with the disk, not the network. */
class PartialWriteError extends Error {
  constructor(cause: unknown) {
    super('Could not write to the partial file', { cause });
    this.name = 'PartialWriteError';
  }
}

/**
 * The error for a partial file that could not be written to: a full disk says so, anything else
 * names the error. The bytes written so far stay, so the same call resumes once that is fixed.
 */
function partialWriteFailed(part: string, err: PartialWriteError, kept: (what: string) => string): ErrorResponse {
  const full = (err.cause as NodeJS.ErrnoException).code === 'ENOSPC';
  return createErrorResponse(
    kept(
      full
        ? `The disk is full: ${part} could not be written. Free some space first.`
        : `${part} could not be written (${errorKind(err.cause)}).`
    ),
    full ? 507 : 500,
    { code: 'validation' }
  );
}

/**
 * Streams one response body into the open partial file and closes it. Returns the reason it
 * stopped early, or undefined when the body ended. A body that goes past `size`, the bytes the
 * catalog lists for the file, is stopped there: the chunk that would pass it is not written.
 *
 * A body that breaks off (the connection is reset, the server stops sending) counts as one that
 * ended: what arrived is in the partial file, and the caller tells by its size whether the file
 * is whole. Only the partial file's own failure is thrown ({@link PartialWriteError}).
 */
async function writeBody(
  res: Response,
  handle: FileHandle,
  control: { abort: AbortController; stopped: () => Stop | undefined; touch: () => void; requestId: string },
  progress: (bytes: number) => void,
  start: number,
  size: number
): Promise<Stop | undefined> {
  let bytes = start;
  try {
    if (res.body) {
      for await (const chunk of res.body) {
        control.touch();
        if (bytes + chunk.byteLength > size) {
          control.abort.abort();
          return 'oversized';
        }
        try {
          await handle.write(chunk);
        } catch (err) {
          throw new PartialWriteError(err);
        }
        bytes += chunk.byteLength;
        progress(bytes);
      }
    }
  } catch (err) {
    const stop = control.stopped();
    if (stop) return stop;
    if (err instanceof PartialWriteError) throw err;
    // Its message is not logged: an error thrown while a request is sent can quote the request.
    logger.debug(`Map download body broke off [${control.requestId}]: ${errorKind(err)}`);
  } finally {
    await handle.close();
  }
  return undefined;
}

/**
 * Downloads one map file of a version to `params.path` (local server only), and can resume:
 *
 * 1. refuses a path `resolveLocalPath` refuses (a network or device path, one out of the files
 *    folder or through a link to nothing in it), and elsewhere than on Windows a path that ends
 *    in a backslash, before anything is asked of the API;
 * 2. reads the catalog (cached) and finds the file, to know its size and checksums;
 * 3. refuses a target that exists unless `overwrite`, that plainly cannot be written, or that
 *    now leads out of the files folder (`writeTargetAt`), and a `<target>.part` that this tool
 *    did not write;
 * 4. writes to `<target>.part`, with `<target>.part.json` beside it saying which catalog file
 *    it holds, and continues an earlier partial file of that same file with a Range request;
 * 5. checks the size and the sha256 (or md5) of the whole file, then puts it in place.
 *
 * A cancelled or stalled download, or one whose connection ends early, keeps the partial file;
 * calling again with the same arguments resumes it. A file that fails its checksum is deleted.
 * The catalog's crc32 is not checked: a file with no sha256 or md5 is checked by size only, and
 * the result says so.
 */
export async function downloadOfflineMap(
  params: DownloadOfflineMapParameters,
  options: DownloadOptions = {},
  deps: OfflineDeps = {}
): Promise<OfflineDownloadResult | ErrorResponse> {
  // One download at a time writes a partial file: a second call for the same target would add
  // its bytes to the same file, and both would fail in ways that look like the network's.
  let held: string | undefined;
  const claim = (part: string): boolean => {
    // By where the file really is, whatever its case: `maps/NL.cmap` and a path through a link
    // to `maps` name the same file as `maps/nl.cmap`.
    const key = sameFileKey(part);
    if (writing.has(key)) return false;
    writing.add(key);
    held = key;
    return true;
  };
  try {
    return await download(params, options, deps, claim);
  } finally {
    if (held !== undefined) writing.delete(held);
  }
}

/** The partial files that a download of this process is writing now. */
const writing = new Set<string>();

/**
 * {@link downloadOfflineMap}, once the target is known to be this call's alone.
 *
 * @param claim - Takes the partial file for this call; false when another call is writing it
 */
async function download(
  params: DownloadOfflineMapParameters,
  options: DownloadOptions,
  deps: OfflineDeps,
  claim: (part: string) => boolean
): Promise<OfflineDownloadResult | ErrorResponse> {
  const platform = options.platform ?? process.platform;
  const given = resolveLocalPath(params.path, platform);
  if (isErrorResponse(given)) return given;
  // Elsewhere than on Windows a backslash is part of a name: `maps\` would be a new file or
  // folder named so, beside `maps`.
  if (platform !== 'win32' && params.path.endsWith('\\')) {
    return createErrorResponse(
      `"${params.path}" ends in a backslash, which is not a folder separator on this system. End a folder with /.`,
      400,
      { code: 'validation' }
    );
  }

  const now = options.now ?? Date.now;
  const catalog = await fetchCatalog(params, deps, now);
  if (isErrorResponse(catalog)) return catalog;
  const found = resolveFile(catalog, params);
  if (isErrorResponse(found)) return found;
  const { file, entry, selector } = found;

  const toFolder = /[\\/]$/.test(params.path) || (await isDirectory(given));
  // The path is resolved and accepted above; the file in a folder is named by the catalog, and a
  // link under that name is refused as not a file.
  const target = await writeTargetAt(toFolder ? join(given, basename(file.path)) : given, params.overwrite);
  if (isErrorResponse(target)) return target;
  const part = target.abs + OFFLINE_MAPS_API.PARTIAL_SUFFIX;
  if (!claim(part)) {
    return createErrorResponse(
      `Another download_offline_map call is downloading to ${target.abs} now. Wait for it to end, or give another path.`,
      409,
      { code: 'validation' }
    );
  }
  const files = await inspectPartial(part, partialInfo(catalog, file, params.standardCatalog), file.size);
  if (isErrorResponse(files)) return files;

  let start = files.start;
  const resumedFrom = start;
  const idleMs = options.idleTimeoutMs ?? OFFLINE_MAPS_API.DOWNLOAD_IDLE_TIMEOUT_MS;
  let lastProgress = 0;
  const progress = (bytes: number): void => {
    if (!options.onProgress) return;
    const t = now();
    if (bytes >= file.size || t - lastProgress >= OFFLINE_MAPS_API.PROGRESS_INTERVAL_MS) {
      lastProgress = t;
      options.onProgress(bytes, file.size);
    }
  };
  const kept = (what: string): string =>
    `${what} The ${mb(start)} MB received so far are kept in ${part}; call download_offline_map again with the ` +
    'same arguments to resume.';

  // At most two requests: a 416 or a server that ignores the range restarts from the beginning once.
  for (let restarts = 0; start < file.size; restarts++) {
    const abort = new AbortController();
    let stop: Stop | undefined;
    const onCancel = (): void => {
      stop = 'cancelled';
      abort.abort();
    };
    if (options.signal?.aborted) onCancel();
    options.signal?.addEventListener('abort', onCancel, { once: true });
    let idle: ReturnType<typeof setTimeout> | undefined;
    const touch = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        stop = 'idle';
        abort.abort();
      }, idleMs);
    };
    touch();

    const requestId = newRequestId();
    try {
      const res = await offlineFetch(
        OFFLINE_MAPS_API.ROUTES.DOWNLOAD,
        {
          ...baseQuery(params.capability, params.standardCatalog),
          map_version: catalog.map_version,
          download: selector,
        },
        { headers: start > 0 ? { Range: `bytes=${start}-` } : {}, signal: abort.signal, requestId },
        deps
      );
      if (isErrorResponse(res)) {
        if (stop === 'cancelled') return cancelled(kept('The download was cancelled.'));
        if (stop === 'idle') return stalled(kept(`No data arrived for ${Math.round(idleMs / 1000)} s.`));
        return wrapError('Could not download the map', res);
      }

      // The rest of exactly this file: another range, or a file of another size, is not continued.
      const rangeOk =
        res.status === 206 && res.headers.get('content-range') === `bytes ${start}-${file.size - 1}/${file.size}`;
      if ((res.status === 416 || (res.status === 206 && !rangeOk)) && restarts === 0) {
        await res.body?.cancel();
        start = 0;
        continue;
      }
      if (res.status !== 200 && !rangeOk) {
        return wrapError(
          'Could not download the map',
          describeOfflineFailure(res.status, await res.text(), res.headers)
        );
      }
      if (res.status === 200) start = 0;

      // A body announced with another length than what is left of the file is not this file:
      // nothing of it is written.
      const announced = announcedLength(res.headers);
      if (announced !== undefined && announced !== file.size - start) {
        abort.abort();
        return await notTheCatalogFile(
          files,
          `the server announces ${announced} bytes where ${file.size - start} were to come`
        );
      }

      let handle: FileHandle;
      try {
        handle = await openPartial(files, start > 0);
      } catch (err) {
        abort.abort();
        return createErrorResponse(`Could not write ${part}: ${errorMessage(err)}`, 500, { code: 'validation' });
      }
      const stopped = await writeBody(
        res,
        handle,
        { abort, stopped: () => stop, touch, requestId },
        progress,
        start,
        file.size
      );
      if (stopped === 'oversized') {
        return await notTheCatalogFile(files, `more than the ${file.size} bytes it lists for the file arrived`);
      }
      try {
        start = await sizeOf(part);
      } catch (err) {
        // Not the network: the partial file is gone or cannot be looked at, as when another
        // program moved or removed it while the map was downloading.
        return createErrorResponse(
          `${part} could not be read after the download wrote to it (${errorKind(err)}): another program moved or ` +
            'removed it. Call download_offline_map again to download the map from the start.',
          500,
          { code: 'validation' }
        );
      }
      if (stopped === 'cancelled') return cancelled(kept('The download was cancelled.'));
      if (stopped === 'idle') return stalled(kept(`No data arrived for ${Math.round(idleMs / 1000)} s.`));
      if (start < file.size) {
        return createErrorResponse(kept('The connection ended before the whole file arrived.'), 503, {
          code: 'network',
          request_id: requestId,
        });
      }
    } catch (err) {
      if (err instanceof PartialWriteError) {
        // Not the network: say what the disk did, and keep what was written for the next call.
        abort.abort();
        start = await sizeOf(part);
        return partialWriteFailed(part, err, kept);
      }
      return wrapError('Could not download the map', offlineFetchError(err, requestId));
    } finally {
      clearTimeout(idle);
      options.signal?.removeEventListener('abort', onCancel);
    }
  }

  // Verify the whole file, then put it in place.
  const size = await sizeOf(part);
  const algorithm = file.sha256 ? 'sha256' : file.md5 ? 'md5' : undefined;
  const expected = algorithm ? file[algorithm] : undefined;
  const actual = algorithm ? await hashFile(part, algorithm) : undefined;
  if (size !== file.size || (expected && actual !== expected.toLowerCase())) {
    return notTheCatalogFile(
      files,
      size !== file.size ? `${size} bytes instead of ${file.size}` : `${algorithm} differs`
    );
  }

  let placed: 'done' | 'taken';
  try {
    placed = await putInPlace(part, target);
  } catch (err) {
    return createErrorResponse(
      `The map was downloaded and verified, but could not be put at ${target.abs}: ${errorMessage(err)}. It is ` +
        `kept in ${part}; call download_offline_map again with the same arguments to put it in place without ` +
        'downloading it again.',
      500,
      { code: 'validation' }
    );
  }
  if (placed === 'taken') {
    return createErrorResponse(
      `${target.abs} appeared while the map was downloading and was not replaced. The verified download is kept ` +
        `in ${part}: call again with overwrite: true if the user wants that file replaced. With another path the ` +
        'map is downloaded again.',
      409,
      { code: 'validation' }
    );
  }
  await discard(files.info);

  return {
    path: target.abs,
    bytes: size,
    sizeMB: mb(size),
    mapVersion: catalog.map_version,
    capability: catalog.capability,
    catalog: catalogName(params.standardCatalog),
    file: file.path,
    ...(entry?.content_id !== undefined ? { contentId: entry.content_id } : {}),
    ...(entry?.country_name ? { country: entry.country_name } : {}),
    ...(entry?.state ? { state: entry.state } : {}),
    resumedFrom,
    verified: algorithm ?? 'size',
    note: algorithm
      ? CONSISTENCY_NOTE
      : `Only the size of this file was checked: the catalog gives no sha256 or md5 for it. ${CONSISTENCY_NOTE}`,
  };
}

/** The error of a download the client cancelled. */
function cancelled(message: string): ErrorResponse {
  return createErrorResponse(message, 499, { code: 'cancelled' });
}

/** The error of a download that received no data for too long. */
function stalled(message: string): ErrorResponse {
  return createErrorResponse(message, 408, { code: 'timeout' });
}
