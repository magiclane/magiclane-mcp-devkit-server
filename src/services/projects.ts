/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { HTTP_CONFIG, PORTAL_API } from '../config/constants.js';
import type { CreateProjectParameters, UpdateProjectParameters } from '../schemas/projects/project-parameters.js';
import type {
  CreateProjectRequest,
  ErrorResponse,
  Project,
  ProjectList,
  UpdateProjectRequest,
} from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import {
  createErrorResponse,
  isAmbiguousOutcome,
  portalJson,
  probablyNotCreated,
  checkFailure,
  unknownCreateOutcome,
  wasAccepted,
  withCallDeadline,
  wrapError,
} from '../utils/requests.js';
import type { RequestDeps } from '../utils/requests.js';
import { logger, loggedName } from '../utils/logger.js';

/** `list_projects` result. */
export interface ProjectListView {
  total: number;
  projects: Project[];
  note: string;
}

/** `create_project` result. */
export interface CreateProjectResult {
  project: Project;
  notes: string[];
}

const NOT_VISIBLE_NOTE =
  'Only active, visible projects are listed; disabled and hidden ones exist only in the developer portal.';

/** Lists the account's active, visible projects (GET /projects). */
export async function listProjects(deps: RequestDeps = {}): Promise<ProjectListView | ErrorResponse> {
  const res = await portalJson<ProjectList>({ method: 'GET', path: PORTAL_API.ROUTES.PROJECTS }, deps);
  if (isErrorResponse(res)) return wrapError('Could not list projects', res);
  // An answer without the list is not an account with no projects.
  if (!Array.isArray(res.projects)) return wrapError('Could not list projects', noProjectList());
  return { total: res.projects.length, projects: res.projects, note: NOT_VISIBLE_NOTE };
}

/** Reads one project (GET /projects/{id}). */
export async function getProject(projectId: string, deps: RequestDeps = {}): Promise<Project | ErrorResponse> {
  const res = await portalJson<Project>({ method: 'GET', path: PORTAL_API.ROUTES.PROJECT(projectId) }, deps);
  if (isErrorResponse(res)) return wrapError('Could not read the project', res);
  return res;
}

/** The error of a project list answer that holds no list: an answer that is not the portal's. */
function noProjectList(): ErrorResponse {
  return createErrorResponse('The project list answer holds no list of projects', 502, { code: 'non_json' });
}

/**
 * The projects of the account that have this name, or the error of a list that cannot be read:
 * "none has the name" and "the list did not answer" are different findings.
 */
async function projectsNamed(name: string, deps: RequestDeps): Promise<Project[] | ErrorResponse> {
  const list = await portalJson<ProjectList>({ method: 'GET', path: PORTAL_API.ROUTES.PROJECTS }, deps);
  if (isErrorResponse(list)) return list;
  // An answer without the list is not "no project has the name": taken so, a project that had
  // the name already would look new after a lost create.
  if (!Array.isArray(list.projects)) return noProjectList();
  return list.projects.filter((p) => p.name === name);
}

/**
 * Creates a project (POST /projects). No API key is created with it.
 *
 * Not idempotent and never retried automatically. Project names are unique in the account, so
 * the projects with that name are read before the request. After a failure that leaves the
 * outcome unknown (a timeout, a network failure, an answer that cannot be read) the list is
 * read again:
 * - a project of that name that was there before is never returned as the new one: after a
 *   failure, it means the create was refused; after a 2xx whose answer could not be read, which
 *   something in front of the portal can send, that no new project is to be seen;
 * - one that was not there before is returned as the created project, with a note;
 * - when the list could not be read before the request, the two cannot be told apart, and the
 *   outcome is reported as not known; so it is when the list cannot be read afterwards.
 *
 * A create the portal accepted (a 2xx whose answer could not be read) made the project, so
 * when the list before the request could not be read, the project of that name is taken as the
 * new one, and is returned. Its note says that only that answer shows it is new: if the account
 * had a project of that name already, it is that one.
 */
export async function createProject(
  params: CreateProjectParameters,
  callDeps: RequestDeps = {}
): Promise<CreateProjectResult | ErrorResponse> {
  // One deadline for the create and the reads around it, so the call answers before the client gives up.
  const deps = withCallDeadline(callDeps);
  const body: CreateProjectRequest = { name: params.name };
  if (params.description !== undefined) body.description = params.description;
  if (params.origins !== undefined) body.origins = params.origins;
  if (params.allowEmptyOrigin !== undefined) body.allowEmptyOrigin = params.allowEmptyOrigin;
  if (params.offlineMapsKey !== undefined) body.offlineMapsKey = params.offlineMapsKey;

  const notes: string[] = ['No API key was created with the project; use create_api_key for that.'];
  // Read before the create: after a lost answer, it tells a new project from one that had the name already.
  const before = await projectsNamed(body.name, deps);
  // Time is kept for the list read that looks for the project when the answer is lost.
  const created = await portalJson<Project>(
    { method: 'POST', path: PORTAL_API.ROUTES.PROJECTS, body, reserveMs: HTTP_CONFIG.SETTLE_RESERVE_MS },
    deps
  );
  if (!isErrorResponse(created)) return { project: created, notes };
  if (!isAmbiguousOutcome(created)) return wrapError('Could not create the project', created);

  // The name was sent by the model, and this line is always printed: cut short and in plain ASCII.
  logger.warn(`create_project outcome unknown (${created.code}); checking for ${loggedName(body.name)}`);
  const after = await projectsNamed(body.name, deps);
  if (isErrorResponse(after)) return unknownCreateOutcome('project', 'list_projects', 'create_project', created, after);
  const found = after.at(0);
  if (!found)
    return probablyNotCreated('project', 'project with that name', 'list_projects', 'create_project', created);

  // Before the accepted create below: a project that had the name already is never the new one,
  // whatever answer the request got.
  if (!isErrorResponse(before) && before.some((p) => p.id === found.id)) {
    if (wasAccepted(created)) {
      // A 2xx that could not be read may not be the portal's: it answers a taken name with a refusal.
      return {
        ...created,
        error:
          `No new project can be seen: the create request was answered with HTTP ${created.status_code}, but the ` +
          `answer could not be read, and the project named "${body.name}" in the list (id ${found.id}) was already ` +
          'in the account before the request, so it is not a new project. Check with list_projects or get_project ' +
          'before calling create_project again.',
      };
    }
    // The name was taken, so the portal refused the create; only its answer was lost.
    return {
      ...created,
      error:
        `The project was not created: a project named "${body.name}" (id ${found.id}) was already in the account ` +
        `before the request, and project names are unique, so the create was refused; its answer was lost ` +
        `(${created.error}). Use that project, or create one with another name.`,
    };
  }

  const differ = differentSettings(body, found);
  const differNote =
    differ.length > 0
      ? ` It shows a different ${differ.join(', ')} from what this call sent: check it with get_project.`
      : '';
  if (wasAccepted(created)) {
    // Without the list from before the request, only the 2xx says the project is new, and a 2xx
    // that could not be read may not be the portal's.
    const unchecked = isErrorResponse(before)
      ? ` The project list could not be read before the request (${checkFailure(before)}), so this rests on ` +
        `that answer alone: if the account already had a project named "${body.name}", this is that project, ` +
        'and no new one was made.'
      : '';
    notes.unshift(
      `The portal accepted the create request (HTTP ${created.status_code}) but its answer could not be read. ` +
        `The project named "${body.name}" in the list is the new one, since project names are unique.` +
        `${differNote}${unchecked}`
    );
    return { project: found, notes };
  }
  if (isErrorResponse(before)) {
    return {
      ...created,
      error:
        `It is not known whether the project was created: the create request failed (${created.error}), and the ` +
        `project list could not be read before it (${checkFailure(before)}), so the project named "${body.name}" ` +
        `that is in the list now (id ${found.id}) cannot be told from one that had the name already. Look at it ` +
        'with get_project before using it or calling create_project again.',
    };
  }
  notes.unshift(
    `The create request failed with "${created.error}" but a project named "${body.name}" that was not in the ` +
      `list before the request now exists, so it was taken as the created project.${differNote}`
  );
  return { project: found, notes };
}

/** The settings a create sent that the found project does not have; empty when all match. */
function differentSettings(sent: CreateProjectRequest, found: Project): string[] {
  const differ: string[] = [];
  if (sent.description !== undefined && found.description !== sent.description) differ.push('description');
  if (sent.origins !== undefined && !sameSet(found.origins, sent.origins)) differ.push('origins');
  if (sent.allowEmptyOrigin !== undefined && found.allowEmptyOrigin !== sent.allowEmptyOrigin) {
    differ.push('allowEmptyOrigin');
  }
  if (sent.offlineMapsKey !== undefined && !found.hasOfflineMapsKey) differ.push('offline maps key');
  return differ;
}

/** Whether two lists hold the same values, whatever their order. */
function sameSet(a: unknown, b: string[]): boolean {
  const key = (list: string[]): string => [...new Set(list)].sort().join('\n');
  return Array.isArray(a) && key(a.map(String)) === key(b);
}

/**
 * Changes a project (PATCH /projects/{id}). Only the fields given are sent; `origins` replaces
 * the whole list.
 */
export async function updateProject(
  params: UpdateProjectParameters,
  deps: RequestDeps = {}
): Promise<Project | ErrorResponse> {
  const body: UpdateProjectRequest = {};
  if (params.name !== undefined) body.name = params.name;
  if (params.description !== undefined) body.description = params.description;
  if (params.origins !== undefined) body.origins = params.origins;
  if (params.allowEmptyOrigin !== undefined) body.allowEmptyOrigin = params.allowEmptyOrigin;
  if (params.offlineMapsKey !== undefined) body.offlineMapsKey = params.offlineMapsKey;

  const res = await portalJson<Project>(
    { method: 'PATCH', path: PORTAL_API.ROUTES.PROJECT(params.projectId), body },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not update the project', res);
  return res;
}
