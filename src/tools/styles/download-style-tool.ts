/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, fileSavingAnnotations, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  DownloadStyleParametersSchema,
  DownloadStyleRemoteParametersSchema,
} from '../../schemas/styles/download-style-parameters.js';
import type { DownloadStyleParameters } from '../../schemas/styles/download-style-parameters.js';
import { DOWNLOAD_DEFAULTS } from '../../config/constants.js';
import { downloadStyle } from '../../services/style-download.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { DownloadStyleResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Downloads a style as JSON or as the .style file the SDK loads. On a local server the download can be
 * written to a file (`path`); over HTTP it always comes back in the result.
 */
export class DownloadStyleTool extends BaseTool<
  typeof DownloadStyleParametersSchema | typeof DownloadStyleRemoteParametersSchema,
  typeof DownloadStyleResultSchema
> {
  readonly name = 'download_style';

  readonly description: string;

  readonly annotations: ToolAnnotations;

  private readonly localFiles: boolean;

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? DownloadStyleParametersSchema : DownloadStyleRemoteParametersSchema,
      outputSchema: DownloadStyleResultSchema,
    });
    this.localFiles = localFiles;
    this.annotations = fileSavingAnnotations('Download Style', localFiles);
    this.description =
      `Download a Magic Lane Studio style${localFiles ? ' as a file' : ''}: format "json" (the style JSON, ` +
      'byte-for-byte the "data" of get_style) or "proto" (the .style file the Magic Lane SDK loads, which the ' +
      'portal builds on request in about a second). ' +
      (localFiles
        ? 'Give a path to write the file to disk — required in practice for "proto", which is otherwise returned ' +
          'base64-encoded only when small. The file is new: an existing one is replaced only with overwrite: true. '
        : 'The download is returned in the result: "json" as data, "proto" base64-encoded and only up to ' +
          `${DOWNLOAD_DEFAULTS.INLINE_PROTO_MAX_BYTES / (1024 * 1024)} MiB. `) +
      'The download reflects the last saved content whether or not the style was published in Studio. When the ' +
      'portal cannot build the .style file, the result carries what it reported, which says what to fix.';
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as DownloadStyleParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.id} (${input.format})`);
    const result = await downloadStyle(input, {}, { localFiles: this.localFiles });
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
