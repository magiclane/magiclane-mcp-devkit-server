/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { RenameApiKeyParametersSchema } from '../../schemas/projects/api-key-parameters.js';
import { renameApiKey } from '../../services/api-keys.js';
import { isErrorResponse } from '../../types/index.js';
import { ApiKeyResultSchema } from '../../schemas/projects/project-results.js';

/** Renames an API key. */
export class RenameApiKeyTool extends BaseTool<typeof RenameApiKeyParametersSchema, typeof ApiKeyResultSchema> {
  readonly name = 'rename_api_key';

  readonly description =
    'Rename an API key of a project, enabled or disabled (name 6–64 characters, unique in the project). Nothing ' +
    'else about a key can be changed here; disabling or deleting keys is only possible in the developer portal. ' +
    'Requires "API keys: Read & write".';

  readonly annotations = {
    title: 'Rename API Key',
    readOnlyHint: false,
    // The old name is replaced and cannot be read back.
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: RenameApiKeyParametersSchema, outputSchema: ApiKeyResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.keyId}`);
    const result = await renameApiKey(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
