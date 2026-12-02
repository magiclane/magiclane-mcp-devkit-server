/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/** `GET /offline_maps/versions`. */
export interface OfflineMapVersions {
  capability: number;
  /** Map versions consumable at that capability, newest first. */
  compatible_maps: string[];
}

/** A file of the catalog: the world basemap or one map. Sizes in bytes; checksums as hex. */
export interface OfflineMapFile {
  path: string;
  size: number;
  crc32?: string;
  md5?: string;
  sha256?: string;
}

/** One downloadable map of the catalog. Further catalog fields (e.g. store_visibility) pass through. */
export interface OfflineMapEntry extends OfflineMapFile {
  content_id: number;
  continent?: string;
  country_name?: string;
  country_iso?: string;
  state?: string;
}

/** `GET /offline_maps/file_list`. */
export interface OfflineMapCatalog {
  capability: number;
  map_version: string;
  /** 1 when the version is a patch on top of a base version. */
  is_patch: number;
  basemap_url: OfflineMapFile;
  map_url: OfflineMapEntry[];
}
