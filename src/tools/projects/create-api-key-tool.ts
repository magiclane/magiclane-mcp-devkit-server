/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { API_KEY_LIMITS } from '../../config/constants.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  CreateApiKeyParametersSchema,
  CreateApiKeyRemoteParametersSchema,
} from '../../schemas/projects/api-key-parameters.js';
import type { CreateApiKeyParameters } from '../../schemas/projects/api-key-parameters.js';
import { createApiKey } from '../../services/api-keys.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { ApiKeyWithNotesResultSchema } from '../../schemas/projects/project-results.js';

/** Creates an API key for a project. */
export class CreateApiKeyTool extends BaseTool<
  typeof CreateApiKeyParametersSchema | typeof CreateApiKeyRemoteParametersSchema,
  typeof ApiKeyWithNotesResultSchema
> {
  readonly name = 'create_api_key';

  readonly description: string;

  readonly annotations: ToolAnnotations;

  private readonly localFiles: boolean;

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? CreateApiKeyParametersSchema : CreateApiKeyRemoteParametersSchema,
      outputSchema: ApiKeyWithNotesResultSchema,
    });
    this.localFiles = localFiles;
    // Creating a key only adds one. On a local server the tool can also save it to a file, and
    // with overwrite replace one, so there it is announced as able to replace something.
    this.annotations = {
      title: 'Create API Key',
      readOnlyHint: false,
      destructiveHint: localFiles,
      idempotentHint: false,
      openWorldHint: true,
    };
    this.description =
      'Create an API key for a project (the key apps use with the Magic Lane SDK and APIs; not the secret key ' +
      'this server runs with). Name 6–64 characters, unique in the project; optional expiry as an ISO date, ' +
      'default 6 months. ' +
      (localFiles
        ? 'The key is masked unless revealToken is true; set that only when the user asks to see the key. To ' +
          'hand the key to the user without showing it here, give tokenPath and it is written to that file (a new ' +
          'file; an existing one is replaced only with overwrite: true). A tokenPath that is refused stops the ' +
          'call before the key is created. '
        : 'The full key is never shown by this server over HTTP; the user can see it in the developer portal. ') +
      `The key can be read again later with get_api_key. A project can have at most ${API_KEY_LIMITS.MAX_PER_PROJECT} ` +
      'active API keys; disabled keys do not count. With that many active the create fails (check with ' +
      'list_api_keys first), and a place is freed by disabling a key in the developer portal. Not idempotent. ' +
      'Requires "API keys: Read & write".';
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as CreateApiKeyParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} "${input.name}" for ${input.projectId}`);
    const result = await createApiKey(input, {
      revealToken: this.localFiles && input.revealToken,
      tokenPath: this.localFiles ? input.tokenPath : undefined,
      localFiles: this.localFiles,
      overwrite: this.localFiles ? input.overwrite : undefined,
    });
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
