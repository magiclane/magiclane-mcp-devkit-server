/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BaseTool, type ToolExtra } from '../base-tool.js';
import { CreateProjectParametersSchema } from '../../schemas/projects/project-parameters.js';
import { createProject } from '../../services/projects.js';
import { isErrorResponse } from '../../types/index.js';
import { CreateProjectResultSchema } from '../../schemas/projects/project-results.js';

/** Creates a project. */
export class CreateProjectTool extends BaseTool<
  typeof CreateProjectParametersSchema,
  typeof CreateProjectResultSchema
> {
  readonly name = 'create_project';

  readonly description =
    'Create a project in the account. Only the name is required (6–64 characters, unique in the account); ' +
    'optional description, allowed web origins (e.g. "https://app.example.com", "*.example.com"), ' +
    'allowEmptyOrigin (default true: native apps and servers without an Origin header) and offlineMapsKey (only ' +
    'for accounts with offline maps). No API key is created with the project: call create_api_key next if the ' +
    'user needs one. Fails when the plan allows no more projects. Not idempotent. Requires "Projects: Read & ' +
    'write". ' +
    'Disabling or deleting projects, hidden projects and reading the offline maps key itself are only ' +
    'possible in the developer portal.';

  readonly annotations = {
    title: 'Create Project',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  };

  constructor() {
    super({ inputSchema: CreateProjectParametersSchema, outputSchema: CreateProjectResultSchema });
  }

  async run(rawInput: unknown, _extra?: ToolExtra): Promise<CallToolResult> {
    const input = this.parseInput(rawInput);
    if (isErrorResponse(input)) return this.errorResponse(input);
    this.log('info', `Executing ${this.name} "${input.name}"`);
    const result = await createProject(input);
    if (isErrorResponse(result)) return this.errorResponse(result);
    return this.structuredResponse(result);
  }
}
