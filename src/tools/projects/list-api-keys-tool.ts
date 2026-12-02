/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra, type ToolOptions } from '../base-tool.js';
import { ListApiKeysParametersSchema } from '../../schemas/projects/api-key-parameters.js';
import { listApiKeys } from '../../services/api-keys.js';
import { isErrorResponse } from '../../types/index.js';
import { ListApiKeysResultSchema } from '../../schemas/projects/project-results.js';

/** Lists a project's API keys, masked. */
export class ListApiKeysTool extends BaseTool<typeof ListApiKeysParametersSchema, typeof ListApiKeysResultSchema> {
  readonly name = 'list_api_keys';

  readonly description: string;

  readonly annotations = {
    title: 'List API Keys',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  /** @param options - `localFiles: false` (HTTP): no tool there returns a full key, and the description says so */
  constructor(options: ToolOptions = {}) {
    super({ inputSchema: ListApiKeysParametersSchema, outputSchema: ListApiKeysResultSchema });
    this.description =
      "List a project's API keys, active and disabled, masked: id, name, expiry (ISO), whether it has expired and " +
      'the last 4 characters. The full keys are never listed; ' +
      ((options.localFiles ?? true)
        ? 'get_api_key returns one when the user asks for it. '
        : 'this server never shows one over HTTP, and the user can see it in the developer portal. ') +
      'Requires "API keys: Read". Disabling or deleting keys is only possible in the developer portal.';
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.projectId}`);
    const result = await listApiKeys(input.projectId);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
