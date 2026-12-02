/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { GetProjectParametersSchema } from '../../schemas/projects/project-parameters.js';
import { getProject } from '../../services/projects.js';
import { isErrorResponse } from '../../types/index.js';
import { ProjectResultSchema } from '../../schemas/projects/project-results.js';

/** Reads one project. */
export class GetProjectTool extends BaseTool<typeof GetProjectParametersSchema, typeof ProjectResultSchema> {
  readonly name = 'get_project';

  readonly description =
    'Read one project of the account: name, description, allowed web origins, allowEmptyOrigin and ' +
    'hasOfflineMapsKey (the offline maps key itself is never returned). Requires "Projects: Read". Disabled and ' +
    'hidden projects are reported as not found.';

  readonly annotations = {
    title: 'Get Project',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: GetProjectParametersSchema, outputSchema: ProjectResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} for ${input.projectId}`);
    const result = await getProject(input.projectId);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
