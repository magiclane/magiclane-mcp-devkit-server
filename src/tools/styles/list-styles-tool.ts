/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { ListStylesParametersSchema } from '../../schemas/styles/list-styles-parameters.js';
import { listStyles } from '../../services/styles.js';
import { isErrorResponse } from '../../types/index.js';
import { ListStylesResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Lists the account's Magic Lane Studio styles.
 */
export class ListStylesTool extends BaseTool<typeof ListStylesParametersSchema, typeof ListStylesResultSchema> {
  readonly name = 'list_styles';

  readonly description =
    'List the Magic Lane Studio styles of the account that owns the secret key, newest first. Returns summaries only ' +
    '(id, name, description, resolution, tags, purposes, updated, published or "never published", version) — ' +
    'never the style content; use get_style for that. Templates are not included (see list_templates). ' +
    'Optional server-side filter by resolution and client-side filter by name.';

  readonly annotations = {
    title: 'List Styles',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: ListStylesParametersSchema, outputSchema: ListStylesResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name}`);
    const result = await listStyles(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
