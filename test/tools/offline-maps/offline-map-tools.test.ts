/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/services/offline-maps.js', () => ({
  listMapVersions: vi.fn(),
  listOfflineMaps: vi.fn(),
  downloadOfflineMap: vi.fn(),
}));

const service = await import('../../../src/services/offline-maps.js');
const { ListOfflineMapVersionsTool } =
  await import('../../../src/tools/offline-maps/list-offline-map-versions-tool.js');
const { ListOfflineMapsTool } = await import('../../../src/tools/offline-maps/list-offline-maps-tool.js');
const { DownloadOfflineMapTool } = await import('../../../src/tools/offline-maps/download-offline-map-tool.js');
import type { ToolExtra } from '../../../src/tools/base-tool.js';

const VERSIONS = { capability: 15, catalog: 'account' as const, latest: '7.546', versions: ['7.546'], note: 'n' };
const MAP = { path: 'basemap/WM_7_546.map', sizeBytes: 10, sizeMB: 0 };
const LIST = {
  capability: 15,
  mapVersion: '7.546',
  isPatch: false,
  catalog: 'account' as const,
  basemap: MAP,
  totalMaps: 0,
  matched: 0,
  continents: {},
  maps: [],
  note: 'n',
};
const DOWNLOAD = {
  path: '/m',
  bytes: 10,
  sizeMB: 0,
  mapVersion: '7.546',
  capability: 15,
  catalog: 'account' as const,
  file: 'basemap/WM_7_546.map',
  resumedFrom: 0,
  verified: 'sha256' as const,
  note: 'n',
};
const ERR = { error: 'nope', status_code: 403, code: 'key_invalid' as const };
const text = (r: { content: unknown[] }): unknown => JSON.parse((r.content[0] as { text: string }).text);

describe('offline maps tools', () => {
  beforeEach(() => vi.clearAllMocks());

  it('annotate the lists as read-only and the download as writing files', () => {
    expect(new ListOfflineMapVersionsTool().annotations.readOnlyHint).toBe(true);
    expect(new ListOfflineMapsTool().annotations.readOnlyHint).toBe(true);
    expect(new DownloadOfflineMapTool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('list_offline_map_versions applies the defaults and returns the result or the error', async () => {
    vi.mocked(service.listMapVersions).mockResolvedValueOnce(VERSIONS).mockResolvedValueOnce(ERR);
    const ok = await new ListOfflineMapVersionsTool().run({});
    expect(vi.mocked(service.listMapVersions).mock.calls[0][0]).toEqual({
      capability: 'latest',
      standardCatalog: false,
    });
    expect(text(ok)).toEqual(VERSIONS);
    expect(ok.structuredContent).toEqual(VERSIONS);
    expect((await new ListOfflineMapVersionsTool().run({ capability: 15 })).isError).toBe(true);
    expect((await new ListOfflineMapVersionsTool().run({ capability: -1 })).isError).toBe(true);
    expect(service.listMapVersions).toHaveBeenCalledTimes(2);
  });

  it('list_offline_maps applies the defaults and refuses a bad version', async () => {
    vi.mocked(service.listOfflineMaps).mockResolvedValueOnce(LIST).mockResolvedValueOnce(ERR);
    await new ListOfflineMapsTool().run({ country: ' NLD ' });
    expect(vi.mocked(service.listOfflineMaps).mock.calls[0][0]).toEqual({
      capability: 'latest',
      mapVersion: 'latest',
      country: 'NLD',
      limit: 50,
      includeChecksums: false,
      standardCatalog: false,
    });
    expect((await new ListOfflineMapsTool().run({})).isError).toBe(true);
    const bad = await new ListOfflineMapsTool().run({ mapVersion: '7' });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(text(bad))).toContain('major.minor');
  });

  it('download_offline_map needs exactly one selector, state only with country, and a version', async () => {
    const run = (args: Record<string, unknown>) =>
      new DownloadOfflineMapTool().run({ mapVersion: '7.546', path: 'm', ...args });
    for (const args of [{}, { file: 'a', contentId: 1 }, { contentId: 1, state: 'Victoria' }]) {
      expect((await run(args)).isError).toBe(true);
    }
    expect((await new DownloadOfflineMapTool().run({ path: 'm', file: 'basemap' })).isError).toBe(true);
    expect(service.downloadOfflineMap).not.toHaveBeenCalled();
  });

  it('download_offline_map passes the cancel signal and returns the result or the error', async () => {
    vi.mocked(service.downloadOfflineMap).mockResolvedValueOnce(DOWNLOAD).mockResolvedValueOnce(ERR);
    const signal = new AbortController().signal;
    const ok = await new DownloadOfflineMapTool().run({ mapVersion: '7.546', path: 'm', file: 'basemap' }, {
      signal,
    } as unknown as ToolExtra);
    expect(text(ok)).toEqual(DOWNLOAD);
    const [params, options] = vi.mocked(service.downloadOfflineMap).mock.calls[0];
    expect(params).toMatchObject({ capability: 'latest', overwrite: false, standardCatalog: false, file: 'basemap' });
    expect(options?.signal).toBe(signal);
    expect(options?.onProgress).toBeUndefined();
    expect((await new DownloadOfflineMapTool().run({ mapVersion: '7.546', path: 'm', contentId: 3 })).isError).toBe(
      true
    );
  });

  it('download_offline_map sends progress notifications when the client asked for them', async () => {
    const sendNotification = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('closed'));
    vi.mocked(service.downloadOfflineMap).mockImplementation(async (_p, options) => {
      options?.onProgress?.(512 * 1024, 2 * 1024 * 1024);
      options?.onProgress?.(2 * 1024 * 1024, 2 * 1024 * 1024);
      return DOWNLOAD;
    });
    const extra = { signal: new AbortController().signal, _meta: { progressToken: 'p1' }, sendNotification };
    await new DownloadOfflineMapTool().run(
      { mapVersion: '7.546', path: 'm', country: 'NLD' },
      extra as unknown as ToolExtra
    );
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(sendNotification.mock.calls[0][0]).toEqual({
      method: 'notifications/progress',
      params: { progressToken: 'p1', progress: 524288, total: 2097152, message: '25% of 2 MB' },
    });
  });
});
