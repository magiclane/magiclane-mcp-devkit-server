/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import type { ToolOptions } from '../base-tool.js';
import {
  CreateStyleParametersSchema,
  CreateStyleRemoteParametersSchema,
} from '../../schemas/styles/create-style-parameters.js';
import type { CreateStyleParameters } from '../../schemas/styles/create-style-parameters.js';
import { createStyle } from '../../services/styles.js';
import type { CreateStyleResult } from '../../services/styles.js';
import { readStyleDocumentFile } from '../../services/style-files.js';
import {
  STYLE_FORMAT_REFERENCE,
  checkLayers,
  checkTemplate,
  warningFields,
  warningsNote,
} from '../../services/style-validation.js';
import type { ErrorResponse } from '../../types/index.js';
import { isErrorResponse } from '../../types/index.js';
import { NOT_POSSIBLE_HERE } from '../../utils/portal-errors.js';
import { withCallDeadline } from '../../utils/requests.js';
import type { RequestDeps } from '../../utils/requests.js';
import { CreateStyleResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Creates a style from a template or from full style JSON. On a local server the JSON can
 * come from a file (`path`) instead of the call itself (`data`).
 */
export class CreateStyleTool extends BaseTool<
  typeof CreateStyleParametersSchema | typeof CreateStyleRemoteParametersSchema,
  typeof CreateStyleResultSchema
> {
  readonly name = 'create_style';

  readonly description: string;

  readonly annotations = {
    title: 'Create Style',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  };

  constructor(options: ToolOptions = {}) {
    const localFiles = options.localFiles ?? true;
    super({
      inputSchema: localFiles ? CreateStyleParametersSchema : CreateStyleRemoteParametersSchema,
      outputSchema: CreateStyleResultSchema,
    });
    this.description =
      'Create a Magic Lane Studio style in the account from a template (templateId from list_templates) or from full ' +
      (localFiles
        ? 'style JSON, given inline (data) or as the path of a JSON file on this computer (path). Exactly one of ' +
          'the three. '
        : 'style JSON (data). Exactly one of the two. ') +
      'To duplicate one of your own styles, get_style it and pass its data ' +
      "(a style id is not accepted as templateId). Returns the new style's summary and version; description, tags " +
      'and purposes, when given, are applied with a second write. Requires a key with "Studio: Read & write". ' +
      'Not idempotent: two calls with the same name create two styles; after a timeout the tool checks the list ' +
      'before reporting failure. Some templates have layers to fix: the result lists them as ' +
      'warnings, each with its fix or the change to make (checked once per template per hour); fix them with ' +
      'update_style and tell ' +
      'the user what you fixed; if one cannot be fixed or the user keeps it, say so and leave it. ' +
      `Style JSON follows the style format, with its traps (colours are ABGR integers): ` +
      `${STYLE_FORMAT_REFERENCE}. ` +
      NOT_POSSIBLE_HERE;
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput) as CreateStyleParameters | ErrorResponse;
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} "${input.name}"${input.path ? ` from ${input.path}` : ''}`);

    // One deadline for the create and for the read of the template that follows it.
    const deps = withCallDeadline();
    if (input.path === undefined) {
      const result = await createStyle(input, deps);
      if (isErrorResponse(result)) return this.errorResponse(result);
      // The schema guarantees exactly one of data and templateId here.
      const source = input.data !== undefined ? { data: input.data } : { templateId: input.templateId! };
      return this.structuredResponse(await withWarnings(result, source, deps));
    }
    const file = await readStyleDocumentFile(input.path);
    if (isErrorResponse(file)) return this.errorResponse(file);
    const { path: _path, ...rest } = input;
    const result = await createStyle({ ...rest, data: file.data }, deps);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(await withWarnings({ ...result, from: file.abs }, { data: file.data }));
  }
}

/**
 * Adds to a create result the warnings of the new style (what to fix), with a note to fix
 * them. The document sent is checked; a style made from a template gets the template's check,
 * which is kept in memory (checkTemplate). When the template cannot be read, a note says how to
 * check the new style instead of failing the create.
 *
 * @param source - The document sent, or the template the style was made from
 */
async function withWarnings<T extends CreateStyleResult>(
  result: T,
  source: { data: unknown } | { templateId: string },
  deps: RequestDeps = {}
): Promise<T> {
  const id = result.style.id;
  const checks = 'data' in source ? checkLayers(source.data) : await checkTemplate(source.templateId, deps);
  if (isErrorResponse(checks)) {
    return {
      ...result,
      notes: [
        ...result.notes,
        `The template was not read, so the new style was not checked for warnings: run validate_style ` +
          `with id ${id} and fix its warnings.`,
      ],
    };
  }
  if (checks.warnings.length === 0) return result;
  const version = result.style.version;
  const update = `with update_style (id ${id}${version === null ? '' : `, baseVersion ${version}`})`;
  // A style found in the list after a lost answer may not be the new one: it is checked first,
  // so that a fix meant for the new style is not written over someone's work.
  const how = result.takenFromList
    ? `once get_style has shown that style ${id} is the one just created, ${update}`
    : update;
  const count = checks.warnings.length + checks.warningsTruncated;
  return { ...result, notes: [...result.notes, warningsNote(count, how)], ...warningFields(checks) };
}
