/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from 'zod';
import { HOME_SHORTHAND_NOTE, OFFLINE_MAPS_API, RELATIVE_PATH_BASE } from '../../config/constants.js';

/** Input schemas of the offline maps tools (Offline Maps API). */

/** Whether download_offline_map may replace a file that already exists. */
export const OverwriteSchema = z
  .boolean()
  .default(false)
  .describe(
    'Replace the file if it already exists. Default false: an existing file is left untouched and the call ' +
      'fails, so set true only when the user asked to replace that file.'
  );

/** `capability`: the map capability of the SDK, or "latest". */
export const CapabilitySchema = z
  .union([z.int().nonnegative(), z.literal('latest')])
  .default('latest')
  .describe(
    'Map capability of the user\'s Magic Lane SDK (an integer), or "latest" for the highest available. Pass the ' +
      "SDK's own capability when known: a higher one may list maps that SDK cannot read."
  );

const MAP_VERSION = /^(latest|\d+\.\d+)$/;

/** A map version, "major.minor", or "latest" where allowed. */
export const MapVersionSchema = z
  .string()
  .regex(MAP_VERSION, 'mapVersion must be "major.minor" (for example "7.546") or "latest"')
  .describe('Map version, "major.minor" as list_offline_map_versions returns it (for example "7.546"), or "latest".');

/** `standardCatalog`: the standard catalog instead of the account's custom one. */
export const StandardCatalogSchema = z
  .boolean()
  .default(false)
  .describe(
    'Use the standard Magic Lane catalog. Default false: an account with a custom map catalog gets that catalog. ' +
      'Custom and standard maps cannot be mixed on a device.'
  );

/** A trimmed filter text of 1–100 characters; `what` names the parameter in the error. */
const FilterText = (what: string): z.ZodString =>
  z.string().trim().min(1, `${what} must not be empty`).max(100, `${what} can be at most 100 characters`);

/** Input of `list_offline_map_versions`. */
export const ListMapVersionsParametersSchema = z.object({
  capability: CapabilitySchema,
  standardCatalog: StandardCatalogSchema,
});
export type ListMapVersionsParameters = z.infer<typeof ListMapVersionsParametersSchema>;

/** Input of `list_offline_maps`. */
export const ListOfflineMapsParametersSchema = z.object({
  capability: CapabilitySchema,
  mapVersion: MapVersionSchema.default('latest'),
  continent: FilterText('continent').optional().describe('Only maps of this continent, e.g. "Europe" (any case).'),
  country: FilterText('country')
    .optional()
    .describe('Only maps of this country: ISO code as in the catalog (e.g. "NLD") or its name (any case).'),
  state: FilterText('state').optional().describe('Only maps of this state or region, for countries split into states.'),
  query: FilterText('query')
    .optional()
    .describe('Text to look for in the country, state, continent and file name (any case).'),
  limit: z
    .int()
    .min(1)
    .max(OFFLINE_MAPS_API.LIST.MAX_LIMIT)
    .default(OFFLINE_MAPS_API.LIST.LIMIT)
    .describe(
      `Most maps to return (1–${OFFLINE_MAPS_API.LIST.MAX_LIMIT}). The counts per continent are always complete.`
    ),
  includeChecksums: z
    .boolean()
    .default(false)
    .describe(
      'Add crc32, md5 and sha256 to each map. Default false: they serve to verify a map file fetched by other means; ' +
        'a download made by this server is verified without them.'
    ),
  standardCatalog: StandardCatalogSchema,
});
export type ListOfflineMapsParameters = z.infer<typeof ListOfflineMapsParametersSchema>;

/** Input of `download_offline_map` (local server only: it writes the file). */
export const DownloadOfflineMapParametersSchema = z
  .object({
    capability: CapabilitySchema,
    mapVersion: MapVersionSchema.describe(
      'Map version to download, as list_offline_maps reports it (for example "7.546"). Required: every map on a ' +
        'device must have the same version as its basemap, so pass the version the device already uses, or ' +
        '"latest" only when downloading a fresh set starting with the basemap.'
    ),
    file: FilterText('file')
      .optional()
      .describe('The map\'s "path" from list_offline_maps, or "basemap" for the world basemap.'),
    contentId: z.int().nonnegative().optional().describe('The map\'s "contentId" from list_offline_maps.'),
    country: FilterText('country')
      .optional()
      .describe('ISO code or name of the country; for a country split into states, add state.'),
    state: FilterText('state').optional().describe('State or region, with country.'),
    path: z
      .string()
      .min(1)
      .describe(
        "Where to save the map: a file path, or a folder to keep the catalog's file name (an existing folder, or " +
          'one ending in /, or in \\ on Windows only). Absolute, or relative to ' +
          `${RELATIVE_PATH_BASE}. A network path is refused. ${HOME_SHORTHAND_NOTE} Maps are large (the ` +
          'basemap about 190 MB, a country up to several GB).'
      ),
    overwrite: OverwriteSchema,
    standardCatalog: StandardCatalogSchema,
  })
  .refine((v) => [v.file, v.contentId, v.country].filter((x) => x !== undefined).length === 1, {
    message: 'Give exactly one of file, contentId and country.',
  })
  .refine((v) => v.state === undefined || v.country !== undefined, {
    message: 'state is used only together with country.',
    path: ['state'],
  });
export type DownloadOfflineMapParameters = z.infer<typeof DownloadOfflineMapParametersSchema>;
