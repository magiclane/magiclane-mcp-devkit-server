/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ZodType } from 'zod';
import type { BaseTool, ToolOptions } from './base-tool.js';
import { ALL_TOOLSETS } from '../config/toolsets.js';
import { createStyleTools } from './styles/index.js';
import { createProjectTools } from './projects/index.js';
import { createOfflineMapTools } from './offline-maps/index.js';

/**
 * Builds a fresh set of tool instances.
 *
 * Both entry points (stdio and HTTP) register the same set; the HTTP server builds
 * a new set per request (stateless mode), so tools must not share mutable state.
 * The HTTP server passes `localFiles: false`, which removes the `path` input from
 * create_style, update_style, download_style and validate_style, and `tokenPath` from
 * get_api_key and create_api_key, and leaves out download_offline_map: over HTTP a path would
 * name a file on the server.
 *
 * `options.toolsets` (MAGICLANE_TOOLSETS) picks the groups to build; the default is all of them.
 * A toolset that is off is not registered at all.
 *
 * Each toolset's tools live in their own folder (`styles/`, `projects/`, `offline-maps/`) with an index.ts that
 * builds them. Further portal modules add a toolset in config/toolsets.ts, a folder here and a
 * branch below.
 */
export function createTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  const toolsets = options.toolsets ?? ALL_TOOLSETS;
  const tools: BaseTool<ZodType, ZodType>[] = [];
  if (toolsets.includes('styles')) tools.push(...createStyleTools(options));
  if (toolsets.includes('projects')) tools.push(...createProjectTools(options));
  if (toolsets.includes('offline_maps')) tools.push(...createOfflineMapTools(options));
  return tools;
}
