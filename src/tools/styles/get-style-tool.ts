/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { STYLE_DOCS } from '../../config/constants.js';
import { GetStyleParametersSchema } from '../../schemas/styles/get-style-parameters.js';
import { getStyle } from '../../services/styles.js';
import { isErrorResponse } from '../../types/index.js';
import { GetStyleResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Reads one style or template, content included.
 */
export class GetStyleTool extends BaseTool<typeof GetStyleParametersSchema, typeof GetStyleResultSchema> {
  readonly name = 'get_style';

  readonly description =
    'Read one Magic Lane Studio style (or template) of the account: its metadata, its current "version" string and, ' +
    'by default, its full style JSON as "data" (170–190 KB). Call this before update_style or edit_style_details ' +
    'to obtain the version to send as baseVersion; set includeData=false when only the metadata is needed. ' +
    'A style of another account is reported as not found. "dataFormat", next to "data", lists the format traps ' +
    '(colours are ABGR integers); before editing, read the essentials with get_style_reference (no arguments, ' +
    `also resource ${STYLE_DOCS.ESSENTIALS_RESOURCE_URI}).`;

  readonly annotations = {
    title: 'Get Style',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: GetStyleParametersSchema, outputSchema: GetStyleResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.id}`);
    const result = await getStyle(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
