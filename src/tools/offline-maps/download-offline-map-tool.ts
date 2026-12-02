/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { DownloadOfflineMapParametersSchema } from '../../schemas/offline-maps/offline-maps-parameters.js';
import type { DownloadOfflineMapParameters } from '../../schemas/offline-maps/offline-maps-parameters.js';
import { downloadOfflineMap } from '../../services/offline-maps.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { DownloadOfflineMapResultSchema } from '../../schemas/offline-maps/offline-maps-results.js';

/**
 * Downloads one offline map file to disk. Local (stdio) server only: maps are hundreds of MB to
 * several GB, so they are never returned inline, and over HTTP a path would name a file on the server.
 */
export class DownloadOfflineMapTool extends BaseTool<
  typeof DownloadOfflineMapParametersSchema,
  typeof DownloadOfflineMapResultSchema
> {
  readonly name = 'download_offline_map';

  readonly description =
    'Download one offline map file (the world basemap or a country or state map) to a local file, choosing it by ' +
    'file (the path from list_offline_maps, or "basemap"), contentId, or country (plus state). The file is checked ' +
    'against its catalog size and checksum before it is put in place. Large maps take minutes; an interrupted or ' +
    'cancelled download keeps a .part file and resumes when called again with the same arguments. An existing ' +
    'file is not replaced unless overwrite is true, and a .part file this tool did not write is never touched: ' +
    'the call is refused. Every map on a device must have the same mapVersion as its basemap and come from the ' +
    'same catalog.';

  readonly annotations = {
    title: 'Download Offline Map',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: DownloadOfflineMapParametersSchema, outputSchema: DownloadOfflineMapResultSchema });
  }

  async run(rawInput: unknown, extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as DownloadOfflineMapParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} (version ${input.mapVersion})`);

    // Progress notifications keep clients that reset their timeout on progress waiting for a long download.
    const progressToken = extra?._meta?.progressToken;
    const onProgress =
      progressToken !== undefined && extra
        ? (bytes: number, total: number): void => {
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: {
                  progressToken,
                  progress: bytes,
                  total,
                  message: `${Math.floor((bytes / total) * 100)}% of ${Math.round(total / (1024 * 1024))} MB`,
                },
              })
              .catch(() => undefined);
          }
        : undefined;

    const result = await downloadOfflineMap(input, { signal: extra?.signal, onProgress });
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
