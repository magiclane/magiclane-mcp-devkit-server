/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { STYLE_DOCS, STYLE_SCHEMA } from '../config/constants.js';
import { getBundledSchema, STYLE_SCHEMA_ID } from '../services/style-validation.js';
import { listTemplates } from '../services/templates.js';
import { isErrorResponse } from '../types/index.js';
import { readStyleDoc, STYLE_DOC_PAGES } from '../services/style-docs.js';
import { STYLE_ESSENTIALS } from './style-essentials.js';
import { ALL_TOOLSETS, type Toolset } from '../config/toolsets.js';
import { cleanResult, withoutHiddenCharacters } from '../utils/untrusted-text.js';

/**
 * Registers the MCP resources the tools refer to:
 *
 * - `magiclane://schemas/engine-style`  the bundled engine style JSON Schema
 * - `magiclane://studio/templates`      the template list, fetched on read
 * - `magiclane://docs/style-essentials` the built-in style editing essentials, as Markdown
 * - `magiclane://docs/<slug>`           the Magic Lane Studio reference pages (style file format, map data
 *                                       sources, layer types reference), read from the website on
 *                                       read and cached, as Markdown
 *
 * All of them belong to the `styles` toolset: with it off, none is registered.
 *
 * @returns The number of resources registered
 */
export function registerResources(server: McpServer, toolsets: readonly Toolset[] = ALL_TOOLSETS): number {
  if (!toolsets.includes('styles')) return 0;
  let count = 0;
  server.registerResource(
    'engine-style-schema',
    STYLE_SCHEMA.RESOURCE_URI,
    {
      title: 'Magic Lane engine style JSON Schema',
      description:
        `The JSON Schema (${STYLE_SCHEMA_ID}) a style document must satisfy; validate_style applies it. ` +
        `Published at ${STYLE_SCHEMA.URL}. The format it checks is explained in resource ` +
        `${STYLE_DOCS.FORMAT_RESOURCE_URI} (${STYLE_SCHEMA.REFERENCE_URL}).`,
      mimeType: 'application/schema+json',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/schema+json', text: JSON.stringify(getBundledSchema()) }],
    })
  );
  count++;

  server.registerResource(
    'studio-templates',
    STYLE_SCHEMA.TEMPLATES_RESOURCE_URI,
    {
      title: 'Magic Lane Studio style templates',
      description: 'The shared templates a new style can be created from (same data as list_templates).',
      mimeType: 'application/json',
    },
    async (uri) => {
      const result = await listTemplates();
      if (isErrorResponse(result)) throw new Error(withoutHiddenCharacters(result.error));
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(cleanResult(result)) }] };
    }
  );
  count++;

  server.registerResource(
    'docs-style-essentials',
    STYLE_DOCS.ESSENTIALS_RESOURCE_URI,
    {
      title: 'Magic Lane Studio reference: Style editing essentials',
      description:
        'What most style edits need, built in (about 7 KB): file layout, drawing order, the data numbers of ' +
        "common layers, paint stop lists, ABGR colours, text codes, icons and fonts, Studio's shared colours, " +
        'checks before saving. Read it before editing style JSON.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: STYLE_ESSENTIALS }] })
  );
  count++;

  for (const page of STYLE_DOC_PAGES) {
    server.registerResource(
      `docs-${page.slug}`,
      page.uri,
      { title: `Magic Lane Studio reference: ${page.title}`, description: page.description, mimeType: 'text/markdown' },
      async (uri) => {
        const text = await readStyleDoc(page.slug);
        if (isErrorResponse(text)) throw new Error(withoutHiddenCharacters(text.error));
        return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
      }
    );
    count++;
  }
  return count;
}
