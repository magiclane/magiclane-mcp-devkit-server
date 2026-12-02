/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra, type ToolOptions } from '../base-tool.js';
import { ListMapVersionsParametersSchema } from '../../schemas/offline-maps/offline-maps-parameters.js';
import type { ListMapVersionsParameters } from '../../schemas/offline-maps/offline-maps-parameters.js';
import { listMapVersions } from '../../services/offline-maps.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { MapVersionsResultSchema } from '../../schemas/offline-maps/offline-maps-results.js';

/** Lists the offline map versions a capability can read. */
export class ListOfflineMapVersionsTool extends BaseTool<
  typeof ListMapVersionsParametersSchema,
  typeof MapVersionsResultSchema
> {
  readonly name = 'list_offline_map_versions';

  readonly description: string;

  readonly annotations = {
    title: 'List Offline Map Versions',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  /** @param options - `localFiles: false` (HTTP): download_offline_map is not offered there, so it is not named */
  constructor(options: ToolOptions = {}) {
    super({ inputSchema: ListMapVersionsParametersSchema, outputSchema: MapVersionsResultSchema });
    this.description =
      'List the offline map versions a Magic Lane SDK of the given map capability can read, newest first, from the ' +
      `Offline Maps API. Use a version with list_offline_maps${(options.localFiles ?? true) ? ' and download_offline_map' : ''}. ` +
      'Every map on a device must have the same version as its basemap.';
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as ListMapVersionsParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} (capability ${input.capability})`);
    const result = await listMapVersions(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
