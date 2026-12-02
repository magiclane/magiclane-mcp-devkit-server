/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ZodType } from 'zod';
import type { BaseTool, ToolOptions } from '../base-tool.js';
import { ListStylesTool } from './list-styles-tool.js';
import { ListTemplatesTool } from './list-templates-tool.js';
import { GetStyleTool } from './get-style-tool.js';
import { DownloadStyleTool } from './download-style-tool.js';
import { CreateStyleTool } from './create-style-tool.js';
import { UpdateStyleTool } from './update-style-tool.js';
import { EditStyleDetailsTool } from './edit-style-details-tool.js';
import { ValidateStyleTool } from './validate-style-tool.js';
import { GetStyleReferenceTool } from './get-style-reference-tool.js';

/**
 * The `styles` toolset: Magic Lane Studio styles, templates, validation and the style reference.
 *
 * @param options - `localFiles: false` (HTTP) removes the file `path` inputs
 */
export function createStyleTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  return [
    new ListStylesTool(),
    new ListTemplatesTool(),
    new GetStyleTool(),
    new DownloadStyleTool(options),
    new CreateStyleTool(options),
    new UpdateStyleTool(options),
    new EditStyleDetailsTool(),
    new ValidateStyleTool(options),
    new GetStyleReferenceTool(),
  ];
}
