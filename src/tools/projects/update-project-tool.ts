/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { UpdateProjectParametersSchema } from '../../schemas/projects/project-parameters.js';
import { updateProject } from '../../services/projects.js';
import { isErrorResponse } from '../../types/index.js';
import { ProjectResultSchema } from '../../schemas/projects/project-results.js';

/** Changes a project. */
export class UpdateProjectTool extends BaseTool<typeof UpdateProjectParametersSchema, typeof ProjectResultSchema> {
  readonly name = 'update_project';

  readonly description =
    'Change a project: name, description, origins, allowEmptyOrigin and/or offlineMapsKey (at least one). ' +
    'Only the fields sent change; origins replaces the whole list (read the project first with get_project and ' +
    'send the full new list to add or remove one origin); "" clears the description. Requires "Projects: Read & ' +
    'write". ' +
    'Disabling or deleting projects, hidden projects and reading the offline maps key itself are only ' +
    'possible in the developer portal.';

  readonly annotations = {
    title: 'Update Project',
    readOnlyHint: false,
    // It replaces values: the name, the description, and the whole origins list.
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: UpdateProjectParametersSchema, outputSchema: ProjectResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.projectId}`);
    const result = await updateProject(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
