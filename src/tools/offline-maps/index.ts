/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ZodType } from 'zod';
import type { BaseTool, ToolOptions } from '../base-tool.js';
import { ListOfflineMapVersionsTool } from './list-offline-map-versions-tool.js';
import { ListOfflineMapsTool } from './list-offline-maps-tool.js';
import { DownloadOfflineMapTool } from './download-offline-map-tool.js';

/**
 * The `offline_maps` toolset: map versions, the catalog and map downloads of the Offline Maps API.
 *
 * @param options - `localFiles: false` (HTTP) leaves out download_offline_map, which writes files
 */
export function createOfflineMapTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  const tools: BaseTool<ZodType, ZodType>[] = [
    new ListOfflineMapVersionsTool(options),
    new ListOfflineMapsTool(options),
  ];
  if (options.localFiles ?? true) tools.push(new DownloadOfflineMapTool());
  return tools;
}
