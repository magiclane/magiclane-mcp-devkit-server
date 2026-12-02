/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import type { OfflineMapCatalog } from '../../src/types/index.js';

/** Small stand-ins for map files, with their real checksums. */
export const BASEMAP_BYTES = new TextEncoder().encode('WORLD-BASEMAP-' + 'w'.repeat(50));
export const NL_BYTES = new TextEncoder().encode('NETHERLANDS-' + 'n'.repeat(100));
export const NSW_BYTES = new TextEncoder().encode('NEW-SOUTH-WALES-' + 's'.repeat(40));
export const VIC_BYTES = new TextEncoder().encode('VICTORIA-' + 'v'.repeat(30));

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex');

export const CATALOG: OfflineMapCatalog = {
  capability: 15,
  map_version: '7.546',
  is_patch: 0,
  basemap_url: { path: 'basemap/WM_7_546.map', size: BASEMAP_BYTES.length, crc32: '00', sha256: sha256(BASEMAP_BYTES) },
  map_url: [
    {
      content_id: 553648134,
      continent: 'Europe',
      country_name: 'Netherlands',
      country_iso: 'NLD',
      path: 'NetherlandsOSM_7_546.cmap',
      size: NL_BYTES.length,
      crc32: '50abc957',
      md5: md5(NL_BYTES),
      sha256: sha256(NL_BYTES).toUpperCase(),
    },
    {
      content_id: 1001,
      continent: 'Oceania',
      country_name: 'Australia',
      country_iso: 'AUS',
      state: 'New South Wales',
      path: 'Australia_New South Wales_7_546.map',
      size: NSW_BYTES.length,
      md5: md5(NSW_BYTES),
    },
    {
      content_id: 1002,
      continent: 'Oceania',
      country_name: 'Australia',
      country_iso: 'AUS',
      state: 'Victoria',
      path: 'Australia_Victoria_7_546.map',
      size: VIC_BYTES.length,
    },
  ],
};

/** The bytes the fake API serves per catalog path. */
export const FILES: Record<string, Uint8Array> = {
  basemap: BASEMAP_BYTES,
  'NetherlandsOSM_7_546.cmap': NL_BYTES,
  'Australia_New South Wales_7_546.map': NSW_BYTES,
  'Australia_Victoria_7_546.map': VIC_BYTES,
};

export interface FakeCall {
  url: URL;
  headers: Record<string, string>;
}

/** How the fake answers a download. */
export interface DownloadBehaviour {
  /** Ignore Range and always answer 200 with the whole file. */
  ignoreRange?: boolean;
  /** Answer 416 to a ranged request. */
  rangeNotSatisfiable?: boolean;
  /** Serve these bytes instead of the real file (a corrupt download). */
  replaceWith?: Uint8Array;
  /** End the body after this many bytes. */
  cutAfter?: number;
  /** Throw this from inside the body after the first chunk. */
  failBody?: Error;
  /** Never send more than the first chunk, and never end. */
  stallAfterFirstChunk?: boolean;
  /** Answer the download with this status and text. */
  status?: number;
  /** Answer 206 without a Content-Range header. */
  noContentRange?: boolean;
  /** Answer 200 with no body at all. */
  nullBody?: boolean;
  /** Never answer the download request until it is aborted. */
  hang?: boolean;
  /** Throw from fetch itself. */
  throws?: Error;
  /** Call this when the first chunk was sent. */
  onFirstChunk?: () => void;
  /** Headers to add to a download answered 200, such as a Content-Length. */
  headers?: Record<string, string>;
}

function bodyOf(bytes: Uint8Array, b: DownloadBehaviour, signal?: AbortSignal | null): ReadableStream<Uint8Array> {
  const half = Math.max(1, Math.floor(bytes.length / 2));
  const chunks = [bytes.slice(0, half), bytes.slice(half)].filter((c) => c.length > 0);
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i === 1 && b.failBody) {
        controller.error(b.failBody);
        return undefined;
      }
      if (i === 1 && b.stallAfterFirstChunk) {
        return new Promise<void>((_resolve, reject) => {
          const fail = (): void => {
            const err = Object.assign(new Error('aborted'), { name: 'AbortError' });
            controller.error(err);
            reject(err);
          };
          if (signal?.aborted) fail();
          signal?.addEventListener('abort', fail);
        });
      }
      if (i >= chunks.length) {
        controller.close();
        return undefined;
      }
      controller.enqueue(chunks[i++]);
      if (i === 1) b.onFirstChunk?.();
      return undefined;
    },
  });
}

/** A fetch that serves the fake Offline Maps API. */
export function fakeOfflineApi(options: { catalog?: unknown; versions?: unknown; download?: DownloadBehaviour } = {}): {
  fetchImpl: typeof fetch;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
    calls.push({ url, headers });
    if (url.pathname.endsWith('/versions')) {
      return Response.json(options.versions ?? { capability: 15, compatible_maps: ['7.546', '7.545'] });
    }
    if (url.pathname.endsWith('/file_list')) return Response.json('catalog' in options ? options.catalog : CATALOG);

    const b = options.download ?? {};
    if (b.throws) throw b.throws;
    if (b.hang) {
      return new Promise<Response>((_resolve, reject) => {
        const fail = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (init?.signal?.aborted) fail();
        init?.signal?.addEventListener('abort', fail);
      });
    }
    if (b.status) return new Response('Bad Request. Wrong/Missing download filename', { status: b.status });
    if (b.nullBody) return new Response(null, { status: 200 });
    if (b.noContentRange && headers.Range) return new Response('partial', { status: 206 });
    const name = url.searchParams.get('download') ?? '';
    let bytes = b.replaceWith ?? FILES[name];
    if (b.cutAfter !== undefined) bytes = bytes.slice(0, b.cutAfter);
    const range = /^bytes=(\d+)-$/.exec(headers.Range ?? '');
    if (range && b.rangeNotSatisfiable) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${bytes.length}` } });
    }
    if (range && !b.ignoreRange) {
      const from = Number(range[1]);
      return new Response(bodyOf(bytes.slice(from), b, init?.signal), {
        status: 206,
        headers: { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` },
      });
    }
    return new Response(bodyOf(bytes, b, init?.signal), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${name}"`,
        ...b.headers,
      },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}
