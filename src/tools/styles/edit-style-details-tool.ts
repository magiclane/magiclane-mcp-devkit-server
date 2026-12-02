/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { EditStyleDetailsParametersSchema } from '../../schemas/styles/edit-style-details-parameters.js';
import { updateStyleDetails } from '../../services/styles.js';
import { isErrorResponse } from '../../types/index.js';
import { NOT_POSSIBLE_HERE } from '../../utils/portal-errors.js';
import { EditStyleDetailsResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Changes a style's name, description, tags or purposes.
 */
export class EditStyleDetailsTool extends BaseTool<
  typeof EditStyleDetailsParametersSchema,
  typeof EditStyleDetailsResultSchema
> {
  readonly name = 'edit_style_details';

  readonly description =
    'Change the name, description, tags and/or purposes of one of your Magic Lane Studio styles. Only the fields ' +
    'sent change: "" clears description, [] clears tags or purposes (never send null). The style content is not ' +
    'touched (use update_style for that). Send the "version" last read as baseVersion; a conflict means the ' +
    'style was saved since — read it again and resend. Limits: name 1–100 characters without line breaks; ' +
    'description up to 1000; up to 20 tags of 1–16 characters without commas; purposes only from the fixed ' +
    'list. Templates cannot be edited. Requires "Studio: Read & write". ' +
    NOT_POSSIBLE_HERE;

  readonly annotations = {
    title: 'Edit Style Details',
    readOnlyHint: false,
    // It replaces values: the name, the description, and the whole tags and purposes lists.
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: EditStyleDetailsParametersSchema, outputSchema: EditStyleDetailsResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.id}`);
    const result = await updateStyleDetails(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
