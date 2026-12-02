/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  UpdateStyleParametersSchema,
  UpdateStyleRemoteParametersSchema,
} from '../../schemas/styles/update-style-parameters.js';
import type { UpdateStyleParameters } from '../../schemas/styles/update-style-parameters.js';
import { replaceStyleContent } from '../../services/styles.js';
import { readStyleDocumentFile } from '../../services/style-files.js';
import {
  STYLE_FORMAT_REFERENCE,
  checkLayers,
  warningFields,
  warningsNote,
  validateStyleDocument,
} from '../../services/style-validation.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { NOT_POSSIBLE_HERE } from '../../utils/portal-errors.js';
import { UpdateStyleResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Saves new content for a style (replaces the whole style JSON). On a local server the
 * document can come from a file (`path`) instead of the call itself (`data`).
 */
export class UpdateStyleTool extends BaseTool<
  typeof UpdateStyleParametersSchema | typeof UpdateStyleRemoteParametersSchema,
  typeof UpdateStyleResultSchema
> {
  readonly name = 'update_style';

  readonly description: string;

  readonly annotations = {
    title: 'Update Style Content',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? UpdateStyleParametersSchema : UpdateStyleRemoteParametersSchema,
      outputSchema: UpdateStyleResultSchema,
    });
    this.description =
      'Saves the new content of the style in Magic Lane Studio: replaces the complete style JSON of one of your ' +
      'styles. Always send the full document (edit the "data" from get_style and send it back) and the "version" ' +
      'you read as baseVersion; if the style was saved since (for example in Studio) the write is refused with a ' +
      'conflict and nothing changes — read again, compare, and resend deliberately, never automatically. ' +
      (localFiles
        ? 'For a large style, send a file instead of data: first read the "version" with get_style (includeData: ' +
          'false), then download_style it with a path, edit the file, and pass that path here (exactly one of data ' +
          'and path) with that version as baseVersion. The document then never has to pass through the ' +
          'conversation, and a save made in Studio after the download is refused, not overwritten. A version read ' +
          'after the edit would let that save be overwritten. '
        : '') +
      'By default the document is validated offline first, reporting every schema problem with its path. A saved ' +
      'document that still has something to fix comes back with warnings: fix them, save again and tell the user ' +
      'what you fixed; if one cannot be fixed or the user keeps it, say so and leave it (warnings never block a ' +
      'save). Name, ' +
      'description, tags and purposes are untouched (use edit_style_details). Requires "Studio: Read & write". ' +
      `The style format, with its traps (colours are ABGR integers): ${STYLE_FORMAT_REFERENCE}. ` +
      NOT_POSSIBLE_HERE;
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as UpdateStyleParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.id}${input.path ? ` from ${input.path}` : ''}`);

    let data = input.data;
    let from: string | undefined;
    if (input.path !== undefined) {
      const file = await readStyleDocumentFile(input.path);
      if (isErrorResponse(file)) return this.errorResponse(file);
      data = file.data;
      from = file.abs;
    }
    // The schema guarantees exactly one of data and path, so data is set here.
    const document = data!;

    if (input.validateOffline) {
      const report = validateStyleDocument(document, 50);
      if (!report.valid) {
        return this.errorResponse({
          error:
            `The style does not match the engine style schema (${report.problems.length}` +
            `${report.truncated ? '+' : ''} problem(s)); nothing was sent to the portal. Fix the problems below or ` +
            'pass validateOffline=false to let the portal decide.',
          status_code: 400,
          code: 'invalid_style',
          details: {
            problems: report.problems,
            truncated: report.truncated,
            warnings: report.warnings,
            notes: report.notes,
            from,
          },
        });
      }
    }

    const result = await replaceStyleContent({ id: input.id, baseVersion: input.baseVersion, data: document });
    if (isErrorResponse(result)) return this.errorResponse(result);
    const saved = from ? { ...result, from } : result;
    const checks = checkLayers(document);
    if (checks.warnings.length === 0) return this.structuredResponse(saved);
    const fix = warningsNote(
      checks.warnings.length + checks.warningsTruncated,
      `with update_style (baseVersion ${result.version})`
    );
    return this.structuredResponse({
      ...saved,
      note: [result.note, fix].filter(Boolean).join(' '),
      ...warningFields(checks),
    });
  }
}
