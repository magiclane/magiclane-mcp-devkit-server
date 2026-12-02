/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { resultObject } from '../styles/style-parameters.js';

/**
 * Output schemas of the offline maps tools: what a successful call returns as
 * `structuredContent` (and, serialized, as its text). Every object is open (see
 * {@link resultObject}).
 */

const CatalogSchema = z
  .enum(['standard', 'account'])
  .describe('"standard": the Magic Lane catalog; "account": the account\'s custom catalog when it has one.');

/** Result of list_offline_map_versions. */
export const MapVersionsResultSchema = resultObject({
  capability: z.number().int().describe('The resolved map capability.'),
  catalog: CatalogSchema,
  latest: z.string().optional().describe('The newest version; absent when there is none.'),
  versions: z.array(z.string()).describe('Map versions the capability can read, newest first.'),
  note: z.string().describe('Things to know about this result.'),
});

/** One map file of a catalog: the basemap, a country or a state. */
export const OfflineMapResultSchema = resultObject({
  contentId: z.number().int().optional().describe('Id of the map in the catalog; the basemap has none.'),
  continent: z.string().optional(),
  country: z.string().optional().describe('Country name.'),
  countryIso: z.string().optional().describe('Country code as the catalog writes it, for example "NLD".'),
  state: z.string().optional().describe('State or region, for a country split into states.'),
  path: z.string().describe('File path in the catalog, which names the map when it is downloaded.'),
  sizeBytes: z.number().int(),
  sizeMB: z.number().describe('Size in MiB, to one decimal.'),
  crc32: z.string().optional().describe('Checksum, with includeChecksums.'),
  md5: z.string().optional().describe('Checksum, with includeChecksums.'),
  sha256: z.string().optional().describe('Checksum, with includeChecksums.'),
});

/** Result of list_offline_maps. */
export const ListOfflineMapsResultSchema = resultObject({
  capability: z.number().int().describe('The resolved map capability.'),
  mapVersion: z.string().describe('The resolved map version.'),
  isPatch: z.boolean().describe('Whether the version is a patch on top of a base version.'),
  catalog: CatalogSchema,
  basemap: OfflineMapResultSchema.describe('The world basemap, which every device needs.'),
  totalMaps: z.number().int().describe('Maps in the whole catalog.'),
  matched: z.number().int().describe('Maps matching the filters; maps holds at most limit of them.'),
  continents: z.record(z.string(), z.number().int()).describe('Map count per continent, over the whole catalog.'),
  maps: z.array(OfflineMapResultSchema).describe('The matching maps, at most limit.'),
  note: z.string().describe('Things to know about this result.'),
});

/** Result of download_offline_map. */
export const DownloadOfflineMapResultSchema = resultObject({
  path: z.string().describe('Absolute path of the downloaded map.'),
  bytes: z.number().int().describe('Size of the file.'),
  sizeMB: z.number().describe('Size in MiB, to one decimal.'),
  mapVersion: z.string().describe('The map version downloaded.'),
  capability: z.number().int().describe('The resolved map capability.'),
  catalog: CatalogSchema,
  file: z.string().describe('The file path in the catalog.'),
  contentId: z.number().int().optional().describe('Id of the map in the catalog; the basemap has none.'),
  country: z.string().optional().describe('Country name.'),
  state: z.string().optional().describe('State or region.'),
  resumedFrom: z.number().int().describe('Bytes already on disk from an earlier, interrupted call.'),
  verified: z
    .enum(['sha256', 'md5', 'size'])
    .describe('What the file was checked against: "size" when the catalog gives no sha256 or md5 for it.'),
  note: z.string().describe('Things to know about this result.'),
});
