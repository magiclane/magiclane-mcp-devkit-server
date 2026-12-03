/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { STYLES_API } from '../config/constants.js';
import type { ErrorResponse, TemplateList } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import { createErrorResponse, portalJson, wrapError } from '../utils/requests.js';
import type { RequestDeps } from '../utils/requests.js';

/** One template variation, flattened so the model can pick a `templateId` directly. */
export interface TemplateRow {
  /** Use as `templateId` in create_style, or as `id` in get_style / download_style. */
  id: string;
  group: string;
  variation: string;
  description: string;
  /** True for the group's "Base" variation (its id equals the group id). */
  isBase: boolean;
}

export interface TemplateListView {
  groups: number;
  templates: TemplateRow[];
  note: string;
}

/**
 * Lists the shared templates (GET /styles/templates) as flat rows.
 */
export async function listTemplates(deps: RequestDeps = {}): Promise<TemplateListView | ErrorResponse> {
  const res = await portalJson<TemplateList>({ method: 'GET', path: STYLES_API.ROUTES.TEMPLATES }, deps);
  if (isErrorResponse(res)) return wrapError('Could not list templates', res);

  // An answer without the groups is not a portal with no templates.
  if (!Array.isArray(res.groups)) {
    return wrapError(
      'Could not list templates',
      createErrorResponse('The template list answer holds no list of templates', 502, { code: 'non_json' })
    );
  }
  const groups = res.groups;
  const templates: TemplateRow[] = [];
  for (const g of groups) {
    for (const v of g.variations ?? []) {
      templates.push({ id: v.id, group: g.name, variation: v.name, description: v.description, isBase: v.id === g.id });
    }
  }
  return {
    groups: groups.length,
    templates,
    note: 'Templates are read-only. Pass a template id as templateId to create_style; the Blank template is not listed.',
  };
}
