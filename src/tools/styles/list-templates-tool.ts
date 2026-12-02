/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { ListTemplatesParametersSchema } from '../../schemas/styles/list-styles-parameters.js';
import { listTemplates } from '../../services/templates.js';
import { isErrorResponse } from '../../types/index.js';
import { ListTemplatesResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Lists the shared style templates.
 */
export class ListTemplatesTool extends BaseTool<
  typeof ListTemplatesParametersSchema,
  typeof ListTemplatesResultSchema
> {
  readonly name = 'list_templates';

  readonly description =
    'List the shared, read-only Magic Lane Studio style templates as flat rows (group, variation, id, description). ' +
    "A row's id is what create_style takes as templateId and what get_style / download_style accept to inspect " +
    'the template. Templates cannot be changed through this server.';

  readonly annotations = {
    title: 'List Style Templates',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: ListTemplatesParametersSchema, outputSchema: ListTemplatesResultSchema });
  }

  async run(_rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    this.log('info', `Executing ${this.name}`);
    const result = await listTemplates();
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
