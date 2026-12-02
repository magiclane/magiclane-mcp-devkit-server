/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, fileSavingAnnotations, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  GetApiKeyParametersSchema,
  GetApiKeyRemoteParametersSchema,
} from '../../schemas/projects/api-key-parameters.js';
import type { GetApiKeyParameters } from '../../schemas/projects/api-key-parameters.js';
import { getApiKey } from '../../services/api-keys.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { ApiKeyWithNotesResultSchema } from '../../schemas/projects/project-results.js';

/** Reads one API key; the full key only on request. */
export class GetApiKeyTool extends BaseTool<
  typeof GetApiKeyParametersSchema | typeof GetApiKeyRemoteParametersSchema,
  typeof ApiKeyWithNotesResultSchema
> {
  readonly name = 'get_api_key';

  readonly description: string;

  readonly annotations: ToolAnnotations;

  private readonly localFiles: boolean;

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? GetApiKeyParametersSchema : GetApiKeyRemoteParametersSchema,
      outputSchema: ApiKeyWithNotesResultSchema,
    });
    this.localFiles = localFiles;
    this.annotations = fileSavingAnnotations('Get API Key', localFiles);
    this.description =
      'Read one API key of a project, enabled or disabled: name, expiry, active, last 4 characters. ' +
      (localFiles
        ? 'The key is masked unless revealToken is true; set that only when the user asks to see the key. To ' +
          'hand the key to the user without showing it here, give tokenPath and it is written to that file (a new ' +
          'file; an existing one is replaced only with overwrite: true). '
        : 'The full key is never shown by this server over HTTP; the user can see it in the developer portal. ') +
      'Requires "API keys: Read".';
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as GetApiKeyParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.keyId}`);
    const result = await getApiKey(input, {
      revealToken: this.localFiles && input.revealToken,
      tokenPath: this.localFiles ? input.tokenPath : undefined,
      localFiles: this.localFiles,
      overwrite: this.localFiles ? input.overwrite : undefined,
    });
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
