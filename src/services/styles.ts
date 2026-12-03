/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { HTTP_CONFIG, STYLES_API } from '../config/constants.js';
import { styleDataNote } from '../config/instructions.js';
import type { ListStylesParameters } from '../schemas/styles/list-styles-parameters.js';
import type { GetStyleParameters } from '../schemas/styles/get-style-parameters.js';
import type { CreateStyleParameters } from '../schemas/styles/create-style-parameters.js';
import type { UpdateStyleParameters } from '../schemas/styles/update-style-parameters.js';
import type { StyleDocumentInput } from '../schemas/styles/style-parameters.js';
import type { EditStyleDetailsParameters } from '../schemas/styles/edit-style-details-parameters.js';
import type {
  CreateStyleRequest,
  ErrorResponse,
  PatchStyleRequest,
  ReplaceStyleRequest,
  Style,
  StyleDocument,
  StyleList,
  StyleSummary,
  WriteReceipt,
} from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import {
  checkFailure,
  createErrorResponse,
  isAmbiguousOutcome,
  portalJson,
  probablyNotCreated,
  unknownCreateOutcome,
  withCallDeadline,
  wasAccepted,
  wrapError,
} from '../utils/requests.js';
import type { RequestDeps } from '../utils/requests.js';
import { describePublished, epochToIso } from '../utils/dates.js';
import { logger, loggedName } from '../utils/logger.js';

/**
 * A style summary as the tools present it: epoch seconds turned into ISO dates,
 * `published` spelled out, everything else as the portal returns it.
 */
export interface StyleSummaryView {
  id: string;
  name: string;
  description: string;
  resolution: string | null;
  tags: string[];
  purposes: string[];
  updated: string | null;
  published: string;
  /** Null when the portal reports none; a write tool needs one as `baseVersion`. */
  version: string | null;
  isTemplate: boolean;
}

/** `get_style` result. */
export interface StyleView extends StyleSummaryView {
  sections?: string[];
  /** The format traps, set just before `data` so that it is read first. */
  dataFormat?: string;
  data?: StyleDocument;
}

/** `list_styles` result. */
export interface StyleListView {
  total: number;
  returned: number;
  styles: StyleSummaryView[];
}

/** Result of `create_style`: the summary plus what happened to the optional details. */
export interface CreateStyleResult {
  style: StyleSummaryView;
  detailsApplied: boolean;
  notes: string[];
  /**
   * Present (true) when the create's answer was lost and the style was found in the list
   * afterwards: a style with the name that was not there before the request.
   */
  takenFromList?: true;
}

/** Result of `update_style`. */
export interface UpdateStyleResult {
  id: string;
  version: string;
  updated: string | null;
  saved: true;
  note: string;
}

/** Converts the portal's summary into the model-facing view. */
export function toSummaryView(s: StyleSummary): StyleSummaryView {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    resolution: s.resolution,
    tags: s.tags,
    purposes: s.purposes,
    updated: epochToIso(s.updated),
    published: describePublished(s.published),
    version: s.version,
    isTemplate: s.isTemplate,
  };
}

/**
 * Lists the account's styles, newest first (GET /styles). The portal returns every
 * style in one response; `nameContains` and `limit` are applied here.
 */
export async function listStyles(
  params: ListStylesParameters,
  deps: RequestDeps = {}
): Promise<StyleListView | ErrorResponse> {
  const res = await portalJson<StyleList>(
    { method: 'GET', path: STYLES_API.ROUTES.LIST, query: { resolution: params.resolution } },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not list styles', res);
  // An answer without the list is not an account with no styles: said so, the user would be
  // told they have none.
  if (!Array.isArray(res.styles)) return wrapError('Could not list styles', noStyleList());

  let styles = res.styles;
  if (params.nameContains) {
    const needle = params.nameContains.toLowerCase();
    styles = styles.filter((s) => s.name.toLowerCase().includes(needle));
  }
  const total = styles.length;
  return { total, returned: Math.min(total, params.limit), styles: styles.slice(0, params.limit).map(toSummaryView) };
}

/**
 * Reads one style or template (GET /styles/{id}), content included unless
 * `includeData` is false.
 */
export async function getStyle(params: GetStyleParameters, deps: RequestDeps = {}): Promise<StyleView | ErrorResponse> {
  const res = await portalJson<Style>({ method: 'GET', path: STYLES_API.ROUTES.BY_ID(params.id) }, deps);
  if (isErrorResponse(res)) return wrapError('Could not read the style', res);
  const view: StyleView = toSummaryView(res);
  const data = res.data ?? {};
  view.sections = Object.keys(data);
  if (params.includeData) {
    view.dataFormat = styleDataNote('metadata' in data);
    view.data = res.data;
  }
  return view;
}

/**
 * Creates a style (POST /styles).
 *
 * Not idempotent: on a timeout, a network failure or a non-JSON 5xx the request may have
 * landed, so the style list is consulted for the name just sent before reporting a failure,
 * and the create is never retried blindly. Styles can share a name, so the ids of the styles
 * with that name are read before the request, and only a style that was not among them is taken
 * as the new one: a style that existed before is somebody's work, which a write meant for the
 * new style would overwrite. A published style is never taken either; a new one never is. When
 * a list cannot be read, the outcome is reported as unknown, never as safe to repeat: a second
 * create could leave a duplicate that this API cannot delete.
 *
 * Description, tags and purposes are ignored by POST and applied with a PATCH
 * afterwards, except to a style taken from the list: it is known by its name only, and a write
 * to the wrong style could not be told from a successful one.
 */
export async function createStyle(
  params: CreateStyleParameters,
  callDeps: RequestDeps = {}
): Promise<CreateStyleResult | ErrorResponse> {
  // One deadline for the create and the reads around it, so the call answers before the client gives up.
  const deps = withCallDeadline(callDeps);
  const body: CreateStyleRequest = { name: params.name };
  if (params.templateId !== undefined) body.templateId = params.templateId;
  if (params.data !== undefined) body.data = params.data as StyleDocument;

  const notes: string[] = [];
  // Read before the create: after a lost answer, it tells the new style from older ones.
  const before = await stylesNamed(params.name, deps);
  // Time is kept for the list read that looks for the style when the answer is lost.
  let created = await portalJson<StyleSummary>(
    { method: 'POST', path: STYLES_API.ROUTES.CREATE, body, reserveMs: HTTP_CONFIG.SETTLE_RESERVE_MS },
    deps
  );
  let takenFromList = false;

  if (isErrorResponse(created) && isAmbiguousOutcome(created)) {
    // The name was sent by the model, and this line is always printed: cut short and in plain ASCII.
    logger.warn(`create_style outcome unknown (${created.code}); checking the list for ${loggedName(params.name)}`);
    if (isErrorResponse(before)) {
      if (wasAccepted(created)) {
        return {
          ...created,
          error:
            `The style was created: the portal accepted the request (HTTP ${created.status_code}), but its answer ` +
            `could not be read, and the style list could not be read before it (${before.error}), so the new style ` +
            'cannot be told from an older one with the same name. Do not call create_style again: call list_styles ' +
            'and look for the name to find the new style.',
        };
      }
      return {
        ...created,
        error:
          `It is not known whether the style was created. The create request failed (${created.error}), and the ` +
          `style list could not be read before it (${before.error}), so a new style could not be told from an ` +
          'older one with the same name. Call list_styles and look for the name before calling create_style again.',
      };
    }
    const after = await stylesNamed(params.name, deps);
    if (isErrorResponse(after)) {
      return namingOlder(unknownCreateOutcome('style', 'list_styles', 'create_style', created, after), before);
    }
    const known = new Set(before.map((s) => s.id));
    // A new style is never published; the list is newest first.
    const found = after.find((s) => !known.has(s.id) && s.published === null);
    if (found) {
      notes.push(
        `The create request failed with "${created.error}" but a style named "${found.name}" that was not in the ` +
          'list before the request now exists, so it was taken as the created style. Verify it is the right one.'
      );
      created = found;
      takenFromList = true;
    } else {
      return namingOlder(
        probablyNotCreated(
          'style',
          'style with that name that was not there before the request',
          'list_styles',
          'create_style',
          created
        ),
        before
      );
    }
  }
  if (isErrorResponse(created)) return wrapError('Could not create the style', created);

  let summary = created;
  let detailsApplied = false;
  const details: PatchStyleRequest = {};
  if (params.description !== undefined) details.description = params.description;
  if (params.tags !== undefined) details.tags = params.tags;
  if (params.purposes !== undefined) details.purposes = params.purposes;
  const hasDetails = Object.keys(details).length > 0;

  if (hasDetails && takenFromList) {
    notes.push(
      'Its description, tags and purposes were not set: the style was identified by its name only. ' +
        `Once you have checked it is the new style, set them with edit_style_details (id ${created.id}, ` +
        `${versionText(created.version)}).`
    );
  } else if (hasDetails) {
    // The version guard is sent whenever the new style has a version to guard with.
    const patch: PatchStyleRequest = created.version === null ? details : { baseVersion: created.version, ...details };
    const patched = await portalJson<StyleSummary>(
      { method: 'PATCH', path: STYLES_API.ROUTES.BY_ID(created.id), body: patch },
      deps
    );
    if (isErrorResponse(patched) && (isAmbiguousOutcome(patched) || (patched.attempts ?? 1) > 1)) {
      // The write may have landed: its answer was lost, or it was sent twice.
      notes.push(
        `The style was created (id ${created.id}) but it is not known whether its details were set: the write ` +
          `that sets them failed (${failureText(patched)}) but may have landed. Read the style with get_style, and ` +
          'set any that are missing with edit_style_details and the version it shows.'
      );
    } else if (isErrorResponse(patched)) {
      notes.push(
        `The style was created (id ${created.id}, ${versionText(created.version)}) but setting its details ` +
          `failed: ${patched.error} Use edit_style_details to set them.`
      );
    } else {
      summary = patched;
      detailsApplied = true;
      notes.push(
        'Description/tags/purposes were set with a second write after creation (the portal ignores them on create).'
      );
    }
  }

  const result: CreateStyleResult = { style: toSummaryView(summary), detailsApplied, notes };
  if (takenFromList) result.takenFromList = true;
  return result;
}

const SAVED_NOTE =
  'Saved in Magic Lane Studio: reads and downloads now return this content. Use the new version as baseVersion ' +
  'for the next write. Publishing is a Studio action and was not changed.';

/**
 * Replaces the whole content of a style (PUT /styles/{id}) guarded by `baseVersion`.
 *
 * When the outcome is not known (the answer was lost, or the save was sent twice and its first
 * attempt may have saved it, even when the second was refused as a conflict) the style is read
 * back: it is reported saved only when it now holds exactly this document (`settleSave`).
 */
export async function replaceStyleContent(
  params: Pick<UpdateStyleParameters, 'id' | 'baseVersion'> & { data: StyleDocumentInput },
  callDeps: RequestDeps = {}
): Promise<UpdateStyleResult | ErrorResponse> {
  // One deadline for the save and the read that settles it, so the call answers before the client gives up.
  const deps = withCallDeadline(callDeps);
  const body: ReplaceStyleRequest = { baseVersion: params.baseVersion, data: params.data as StyleDocument };
  const res = await portalJson<WriteReceipt>(
    { method: 'PUT', path: STYLES_API.ROUTES.BY_ID(params.id), body, reserveMs: HTTP_CONFIG.SETTLE_RESERVE_MS },
    deps
  );
  if (!isErrorResponse(res)) {
    return { id: res.id, version: res.version, updated: epochToIso(res.updated), saved: true, note: SAVED_NOTE };
  }
  return settleSave(
    params.id,
    res,
    'save the style',
    // A style without a version could not be saved over again, so it is not taken as saved.
    (style) => style.version !== null && sameJson(style.data, params.data),
    (style, how) => ({
      id: style.id,
      version: style.version as string,
      updated: epochToIso(style.updated),
      saved: true,
      note: `${how} ${SAVED_NOTE}`,
    }),
    deps
  );
}

/**
 * Changes name, description, tags and/or purposes (PATCH /styles/{id}) guarded by
 * `baseVersion`. Only the fields given are sent; `""` clears a string, `[]` an array.
 * An unknown outcome is settled by reading the style back, as for `replaceStyleContent`.
 */
export async function updateStyleDetails(
  params: EditStyleDetailsParameters,
  callDeps: RequestDeps = {}
): Promise<(StyleSummaryView & { note?: string }) | ErrorResponse> {
  // One deadline for the save and the read that settles it, as in replaceStyleContent.
  const deps = withCallDeadline(callDeps);
  const changes: Omit<PatchStyleRequest, 'baseVersion'> = {};
  if (params.name !== undefined) changes.name = params.name;
  if (params.description !== undefined) changes.description = params.description;
  if (params.tags !== undefined) changes.tags = params.tags;
  if (params.purposes !== undefined) changes.purposes = params.purposes;
  const body: PatchStyleRequest = { baseVersion: params.baseVersion, ...changes };

  const res = await portalJson<StyleSummary>(
    { method: 'PATCH', path: STYLES_API.ROUTES.BY_ID(params.id), body, reserveMs: HTTP_CONFIG.SETTLE_RESERVE_MS },
    deps
  );
  if (!isErrorResponse(res)) return toSummaryView(res);
  return settleSave(
    params.id,
    res,
    'edit the style details',
    // Purposes are compared as a set: the portal removes repeated ones. Tags keep the order they
    // were sent in, so a list in another order is a change that was not saved.
    (style) =>
      Object.entries(changes).every(([field, sent]) => {
        const now = style[field as keyof typeof changes];
        return field === 'purposes' ? sameJson(asSet(now), asSet(sent)) : sameJson(now, sent);
      }),
    (style, how) => ({ ...toSummaryView(style), note: how }),
    deps
  );
}

/**
 * The answer to a save that failed, once its outcome is settled.
 *
 * A failure that says nothing about the outcome is reported as it is. Two failures leave it
 * unknown, and then the style is read back:
 * - the answer was lost (`isAmbiguousOutcome`): the save may or may not have landed;
 * - the save was sent twice (`attempts`): its first attempt failed in a way that may have saved
 *   it, so even a conflict on the second may be the first attempt's own save. A failure on the
 *   first attempt only, a conflict included, is certain and is not read back.
 *
 * The save is reported done when the style now holds what was sent (`holds`). When it does not,
 * a lost answer is reported as probably not saved, and a conflict on a second attempt as not
 * known: the first attempt may have saved the change before someone else saved over it. When
 * the style cannot be read either, the answer says the outcome is not known. None of these
 * answers says "Nothing was saved".
 */
async function settleSave<T>(
  id: string,
  failed: ErrorResponse,
  what: string,
  holds: (style: Style) => boolean,
  done: (style: Style, how: string) => T,
  deps: RequestDeps
): Promise<T | ErrorResponse> {
  const retried = (failed.attempts ?? 1) > 1;
  if (!retried && !isAmbiguousOutcome(failed)) return wrapError(`Could not ${what}`, failed);

  logger.warn(`Could not tell whether the write to style ${id} landed (${failed.code}); reading it back`);
  const style = await portalJson<Style>({ method: 'GET', path: STYLES_API.ROUTES.BY_ID(id) }, deps);
  if (isErrorResponse(style)) {
    const sent = retried
      ? `the request was sent twice: the first attempt may have saved it, and the second failed (${failureText(failed)})`
      : `the attempt to ${what} failed (${failed.error})`;
    return {
      ...failed,
      error:
        `It is not known whether the change was saved: ${sent}, and reading the style back failed too ` +
        `(${checkFailure(style)}). Read it with get_style and compare before saving again.`,
    };
  }
  if (holds(style)) {
    return done(
      style,
      // A conflict reaches here only on a second attempt.
      failed.code === 'conflict'
        ? 'The first attempt failed and was sent again; the second was refused as a conflict because the first ' +
            'had already saved the change. Reading the style back confirmed it.'
        : `The answer was lost (${failureText(failed)}), but reading the style back confirmed the change.`
    );
  }
  // A conflict reaches here only on a second attempt, and the style does not hold the change.
  // The conflict's own message ends "Nothing was saved", which is not known: the first attempt
  // may have saved the change before someone else saved over it. So the answer says what is
  // known, and gives the version the style has now.
  if (failed.code === 'conflict') {
    const current = style.version ?? failed.current_version;
    return {
      ...failed,
      ...(current === undefined ? {} : { current_version: current }),
      error:
        `Could not ${what}: the request was sent twice, and the second attempt was refused as a conflict. The ` +
        'style does not hold the change now: either it was never saved, or the first attempt saved it and someone ' +
        `saved over it since. Read the style again with get_style${current === undefined ? '' : ` (it is at version "${current}")`}, ` +
        'check what it holds, and save again with its version as baseVersion.',
    };
  }
  // The failure is quoted without its own verdict: a refusal on a second attempt ends "Nothing
  // was saved", which the sentence after it would contradict.
  const sent = retried
    ? `the request was sent twice, and the second attempt failed (${failureText(failed)})`
    : failureText(failed);
  return {
    ...failed,
    error:
      `Could not ${what}: ${sent}. Reading the style back did not show the change, so it was probably not saved; ` +
      'a slow save can still land, so read it with get_style before saving again.',
  };
}

/**
 * What a write's failure said, for an answer that cannot rule out that the write landed: without
 * the full stop it may end with, since it is put inside a sentence, and without the verdict of a
 * refusal. A conflict or an invalid style ends "Nothing was saved", which is not known after a
 * second attempt.
 */
function failureText(failed: ErrorResponse): string {
  if (failed.code === 'conflict') return 'a conflict: the style had changed since it was read';
  // Cut by hand, not with a pattern: the text can hold a message of the portal's, of any length.
  const verdict = 'Nothing was saved.';
  const text = failed.error.endsWith(verdict) ? failed.error.slice(0, -verdict.length).trimEnd() : failed.error;
  return text.endsWith('.') ? text.slice(0, -1) : text;
}

/** Whether two JSON values are equal, whatever the order of their object keys. */
function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * A JSON value as text with the keys of every object in one fixed order: that of their code
 * units. Not the order of a language (`localeCompare`): there, two keys that are different text
 * can compare as equal, and then keep the order they came in, so the same document would read
 * as two.
 */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? // The keys of one object are all different, so one of the two is always the smaller.
        Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );
}

/** A list as a sorted set of its values, anything else as it is. */
function asSet(value: unknown): unknown {
  return Array.isArray(value) ? [...new Set(value.map(String))].sort() : value;
}

/** The error of a style list answer that holds no list: an answer that is not the portal's. */
function noStyleList(): ErrorResponse {
  return createErrorResponse('The style list answer holds no list of styles', 502, { code: 'non_json' });
}

/**
 * The styles with exactly this name, newest first, or the error of a list that cannot be read:
 * "none has the name" and "the list did not answer" are different findings.
 */
async function stylesNamed(name: string, deps: RequestDeps): Promise<StyleSummary[] | ErrorResponse> {
  const list = await portalJson<StyleList>({ method: 'GET', path: STYLES_API.ROUTES.LIST }, deps);
  if (isErrorResponse(list)) return list;
  // An answer without the list is not "no style has the name": taken so, every style would
  // look new after a lost create, and an older one could be taken for it.
  if (!Array.isArray(list.styles)) return noStyleList();
  const trimmed = name.trim();
  return list.styles.filter((s) => s.name === trimmed);
}

/** How many ids an answer names of the styles that already had a name; the rest are counted. */
const MAX_OLDER_IDS = 10;

/**
 * Adds to the error of a create whose outcome is unclear the styles that had the name before
 * the request. The error sends the model to look for the name in the list, and style names are
 * not unique: without their ids it could take one of the user's older styles for the new one
 * and save over it.
 *
 * @param err - The error, which ends with a full sentence
 * @param before - The styles with that name read before the create
 */
function namingOlder(err: ErrorResponse, before: StyleSummary[]): ErrorResponse {
  if (before.length === 0) return err;
  const ids = before.slice(0, MAX_OLDER_IDS).map((s) => s.id);
  const more = before.length - ids.length;
  return {
    ...err,
    error:
      `${err.error} ${before.length === 1 ? 'One style' : `${before.length} styles`} already had this name before ` +
      `the request and ${before.length === 1 ? 'is' : 'are'} not the new style: ${ids.join(', ')}` +
      `${more > 0 ? ` and ${more} more` : ''}. Never save into ${before.length === 1 ? 'it' : 'them'} as if ` +
      `${before.length === 1 ? 'it' : 'they'} were new.`,
  };
}

/** How a note names a style's version: quoted, or said to be missing. */
function versionText(version: string | null): string {
  return version === null ? 'no version' : `version "${version}"`;
}
