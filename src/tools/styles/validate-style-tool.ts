/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  ValidateStyleParametersSchema,
  ValidateStyleRemoteParametersSchema,
} from '../../schemas/styles/validate-style-parameters.js';
import type { ValidateStyleParameters } from '../../schemas/styles/validate-style-parameters.js';
import { validateStyle, STYLE_FORMAT_REFERENCE } from '../../services/style-validation.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { ValidateStyleResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Validates a style document offline against the bundled engine style schema. On a local
 * server the document can also come from a file (`path`).
 */
export class ValidateStyleTool extends BaseTool<
  typeof ValidateStyleParametersSchema | typeof ValidateStyleRemoteParametersSchema,
  typeof ValidateStyleResultSchema
> {
  readonly name = 'validate_style';

  readonly description =
    'Validate a Magic Lane style JSON document offline against the published engine style schema, without calling ' +
    'the portal (unless an id is given, which fetches the style first). Reports every problem with its JSON path, ' +
    'unlike the portal which reports only the first. Of the rules the schema cannot express ' +
    '("checksNotInSchema" lists them all), it checks layer id order, group and icon references, unique image ' +
    'ids, minzoom ≤ maxzoom and the declared satellite source, and reports them as warnings; it does not check ' +
    'that the background layer comes last, that image and font data are real files, nor image sizes. "warnings" ' +
    'lists what to fix before saving, also when it came from a template: apply each "fix", ask the user where ' +
    '"askUser" is true, make the change the message names where there is neither, and tell the user what you ' +
    'fixed. If one cannot be fixed, or the user keeps it, say so and leave it: warnings never block a save. ' +
    '"warnings" holds only the checks this server makes, so an empty list does not mean Studio shows no warning. ' +
    '"notes" need no change. Use it before update_style or create_style with data. Reference: ' +
    STYLE_FORMAT_REFERENCE;

  readonly annotations = {
    title: 'Validate Style',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    // With an id it reads the style from the portal.
    openWorldHint: true,
  };

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? ValidateStyleParametersSchema : ValidateStyleRemoteParametersSchema,
      outputSchema: ValidateStyleResultSchema,
    });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as ValidateStyleParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name}`);
    const result = await validateStyle(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
