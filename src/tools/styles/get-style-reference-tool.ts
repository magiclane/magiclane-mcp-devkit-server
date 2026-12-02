/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { STYLE_DOCS } from '../../config/constants.js';
import { GetStyleReferenceParametersSchema } from '../../schemas/styles/get-style-reference-parameters.js';
import { docOutline, pageOverview, pickSections, readStyleDoc } from '../../services/style-docs.js';
import { STYLE_ESSENTIALS } from '../../resources/style-essentials.js';
import { isErrorResponse } from '../../types/index.js';
import { StyleReferenceResultSchema } from '../../schemas/styles/style-results.js';

/**
 * Reads the style reference as Markdown: the built-in essentials, or a full page from the
 * website, whole, by section, or as an outline. The same pages are resources; this tool
 * exists because not every client lets the model read resources itself.
 */
export class GetStyleReferenceTool extends BaseTool<
  typeof GetStyleReferenceParametersSchema,
  typeof StyleReferenceResultSchema
> {
  readonly name = 'get_style_reference';

  readonly description =
    'Read the Magic Lane Studio style reference, as Markdown. Without arguments: the style editing essentials (built ' +
    'in, about 7 KB): file layout, drawing order, the data numbers of common layers, paint stop lists, ABGR ' +
    "colours, text codes, icons and fonts, Studio's shared colours, checks before saving. Read them before " +
    'editing style JSON. The full pages come from developer.magiclane.com: "style-file-format" (the whole ' +
    'format), "map-data-sources" (every layer data number and the POI categories by metaCategoryID) and ' +
    '"layer-types-reference" (every layer type and the paint properties it takes; long, so without "section" ' +
    'you get its outline). "section" returns only the parts whose heading contains it. The same pages are ' +
    `resources ${STYLE_DOCS.RESOURCE_URI_PREFIX}<page>.`;

  readonly annotations = {
    title: 'Get Style Reference',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: GetStyleReferenceParametersSchema, outputSchema: StyleReferenceResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.page}${input.section ? ` / ${input.section}` : ''}`);

    const page = input.page === STYLE_DOCS.ESSENTIALS ? STYLE_ESSENTIALS : await readStyleDoc(input.page);
    if (isErrorResponse(page)) return this.errorResponse(page);

    if (input.section) {
      const picked = pickSections(page, input.section);
      if (picked === undefined) {
        return this.errorResponse({
          error: `No heading of "${input.page}" contains "${input.section}". Its headings:\n${docOutline(page)}`,
          status_code: 404,
          code: 'validation',
        });
      }
      return this.markdownResponse({ page: input.page, section: input.section, outline: false, markdown: picked });
    }
    const outline = page.length > STYLE_DOCS.MAX_WHOLE_PAGE_CHARS;
    return this.markdownResponse({ page: input.page, outline, markdown: outline ? pageOverview(page) : page });
  }

  /** The text block is the Markdown itself, not JSON-encoded; the structured result carries it too. */
  private markdownResponse(result: z.infer<typeof StyleReferenceResultSchema>): CallToolResult {
    return this.structuredResponse(result, result.markdown);
  }
}
