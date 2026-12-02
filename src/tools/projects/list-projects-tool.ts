/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { ListProjectsParametersSchema } from '../../schemas/projects/project-parameters.js';
import { listProjects } from '../../services/projects.js';
import { isErrorResponse } from '../../types/index.js';
import { ListProjectsResultSchema } from '../../schemas/projects/project-results.js';

/** Lists the account's projects. */
export class ListProjectsTool extends BaseTool<typeof ListProjectsParametersSchema, typeof ListProjectsResultSchema> {
  readonly name = 'list_projects';

  readonly description =
    "List the account's active, visible projects (applications that own API keys): id, name, description, " +
    'allowed web origins, allowEmptyOrigin and whether an offline maps key is set. Use a project id with ' +
    'get_project, update_project and the API key tools. Requires "Projects: Read". ' +
    'Disabling or deleting projects, hidden projects and reading the offline maps key itself are only ' +
    'possible in the developer portal.';

  readonly annotations = {
    title: 'List Projects',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: ListProjectsParametersSchema, outputSchema: ListProjectsResultSchema });
  }

  async run(_rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    this.log('info', `Executing ${this.name}`);
    const result = await listProjects();
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
