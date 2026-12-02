/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ZodType } from 'zod';
import type { BaseTool, ToolOptions } from '../base-tool.js';
import { ListProjectsTool } from './list-projects-tool.js';
import { GetProjectTool } from './get-project-tool.js';
import { CreateProjectTool } from './create-project-tool.js';
import { UpdateProjectTool } from './update-project-tool.js';
import { ListApiKeysTool } from './list-api-keys-tool.js';
import { GetApiKeyTool } from './get-api-key-tool.js';
import { CreateApiKeyTool } from './create-api-key-tool.js';
import { RenameApiKeyTool } from './rename-api-key-tool.js';

/**
 * The `projects` toolset: developer portal projects and their API keys.
 *
 * @param options - `localFiles: false` (HTTP) removes the `tokenPath` inputs
 */
export function createProjectTools(options: ToolOptions = {}): BaseTool<ZodType, ZodType>[] {
  return [
    // Projects
    new ListProjectsTool(),
    new GetProjectTool(),
    new CreateProjectTool(),
    new UpdateProjectTool(),
    // API keys of a project
    new ListApiKeysTool(options),
    new GetApiKeyTool(options),
    new CreateApiKeyTool(options),
    new RenameApiKeyTool(),
  ];
}
