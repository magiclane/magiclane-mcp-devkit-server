/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra, type ToolOptions } from '../base-tool.js';
import { ListOfflineMapsParametersSchema } from '../../schemas/offline-maps/offline-maps-parameters.js';
import type { ListOfflineMapsParameters } from '../../schemas/offline-maps/offline-maps-parameters.js';
import { listOfflineMaps } from '../../services/offline-maps.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { ListOfflineMapsResultSchema } from '../../schemas/offline-maps/offline-maps-results.js';

/** Lists and filters the offline maps catalog of one map version. */
export class ListOfflineMapsTool extends BaseTool<
  typeof ListOfflineMapsParametersSchema,
  typeof ListOfflineMapsResultSchema
> {
  readonly name = 'list_offline_maps';

  readonly description: string;

  private readonly localFiles: boolean;

  readonly annotations = {
    title: 'List Offline Maps',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  /** @param options - `localFiles: false` (HTTP): maps are not downloaded there, and the description and the note say so */
  constructor(options: ToolOptions = {}) {
    super({ inputSchema: ListOfflineMapsParametersSchema, outputSchema: ListOfflineMapsResultSchema });
    this.localFiles = options.localFiles ?? true;
    this.description =
      'List the downloadable offline maps of one map version: the world basemap and the per-country and per-state ' +
      'map files, with content id, continent, country, state, file path and size. The catalog has hundreds of maps, ' +
      'so filter by continent, country, state or query; the result always counts the maps per continent. ' +
      (this.localFiles
        ? "Use a map's path or contentId with download_offline_map, together with this result's mapVersion."
        : 'This server does not download map files; the local server does, with download_offline_map.');
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as ListOfflineMapsParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} (version ${input.mapVersion})`);
    const result = await listOfflineMaps(input, {}, { localFiles: this.localFiles });
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
