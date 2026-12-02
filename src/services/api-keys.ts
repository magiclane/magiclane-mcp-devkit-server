/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { API_KEY_LIMITS, HTTP_CONFIG, PORTAL_API } from '../config/constants.js';
import { isoToEpochSeconds } from '../schemas/projects/api-key-parameters.js';
import type {
  CreateApiKeyParameters,
  GetApiKeyParameters,
  RenameApiKeyParameters,
} from '../schemas/projects/api-key-parameters.js';
import type { ApiKey, ApiKeyList, CreateApiKeyRequest, ErrorResponse } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import {
  createErrorResponse,
  isAmbiguousOutcome,
  portalJson,
  probablyNotCreated,
  checkFailure,
  createdUnread,
  unknownCreateOutcome,
  wasAccepted,
  withCallDeadline,
  wrapError,
} from '../utils/requests.js';
import type { RequestDeps } from '../utils/requests.js';
import { epochToIso } from '../utils/dates.js';
import { logger, loggedName } from '../utils/logger.js';
import { errorMessage } from '../utils/errors.js';
import { resolveWritePath, writeLocalFile } from '../utils/local-paths.js';
import type { WriteTarget } from '../utils/local-paths.js';

/**
 * An API key as the tools present it. The full key (`token`) is present only when the caller
 * asked for it; otherwise only `masked` shows its last characters.
 */
export interface ApiKeyView {
  id: string;
  name: string;
  /** ISO date-time of the expiry. */
  expiresAt: string | null;
  expired: boolean;
  /** Last characters of the key. */
  masked: string;
  /** Single key only: false for a disabled key. */
  active?: boolean;
  /** The full API key: only with revealToken. */
  token?: string;
  /** Absolute path the full key was written to: only with tokenPath. */
  tokenSavedTo?: string;
}

/** `list_api_keys` result. */
export interface ApiKeyListView {
  projectId: string;
  active: ApiKeyView[];
  disabled: ApiKeyView[];
  note: string;
}

/** What to do with the full key of a single key or a new key. */
export interface TokenOptions {
  /** Only honoured when the server may write local files (stdio). */
  revealToken?: boolean;
  /** Only honoured when the server may write local files (stdio). */
  tokenPath?: string;
  /** Replace the file at tokenPath when it exists. Default false: an existing file is refused. */
  overwrite?: boolean;
  /** False over HTTP, where the full key can be neither shown nor saved: the notes say so. Default true. */
  localFiles?: boolean;
}

/**
 * Where the full key may be written, decided before the portal is asked: a tokenPath that is
 * refused (a network path, a file that exists while `overwrite` is not set) stops the call
 * without reading or creating a key.
 */
async function tokenTarget(options: TokenOptions): Promise<WriteTarget | ErrorResponse | undefined> {
  if (!options.tokenPath) return undefined;
  return resolveWritePath(options.tokenPath, options.overwrite);
}

const HIDDEN_NOTE =
  'The full key is not shown. Call get_api_key with revealToken: true only if the user asks to see it' +
  ' (or with tokenPath to save it to a file).';

const HIDDEN_REMOTE_NOTE =
  'The full key is not shown: this server never shows it over HTTP. The user can see it in the developer portal.';

/** Converts the portal's key into the model-facing view, without the token. */
export function toKeyView(k: ApiKey, nowSeconds = Math.floor(Date.now() / 1000)): ApiKeyView {
  const view: ApiKeyView = {
    id: k.id,
    name: k.name,
    expiresAt: epochToIso(k.expiresAt),
    expired: typeof k.expiresAt === 'number' && k.expiresAt <= nowSeconds,
    masked: `…${(k.last4 ?? '').slice(-API_KEY_LIMITS.MASK_VISIBLE_CHARS)}`,
  };
  if (k.active !== undefined) view.active = k.active;
  return view;
}

/**
 * Applies the token options to a key: writes its `token` to `target` (the checked tokenPath)
 * and/or puts it in the view. A key that came without its token cannot be saved or shown, which
 * a note then says. Returns an ErrorResponse only when the file cannot be written.
 */
async function presentToken(
  key: ApiKey,
  options: TokenOptions,
  target: WriteTarget | undefined,
  notes: string[]
): Promise<ApiKeyView | ErrorResponse> {
  const view = toKeyView(key);
  if (!key.token) {
    // Nothing to save or show. Say so: a tokenPath that was accepted would otherwise look honoured.
    if (target || options.revealToken) {
      notes.push(
        `The portal did not return the full key, so it could not be ${target ? `written to ${target.abs}` : 'shown'}.`
      );
    }
    return view;
  }
  if (target) {
    const { abs } = target;
    let leftover: string | undefined;
    try {
      // A new file, replaced ones included: readable only by the user from the start.
      leftover = await writeLocalFile(target, key.token + '\n', 0o600);
    } catch (err) {
      return createErrorResponse(`Could not write the API key to ${abs}: ${errorMessage(err)}`, 500, {
        code: 'validation',
      });
    }
    view.tokenSavedTo = abs;
    notes.push(`The full key was written to ${abs}; it is not repeated here.`);
    if (leftover) {
      notes.push(
        `A temporary file beside it, ${leftover}, could not be removed. It holds the key too, readable only by ` +
          'the user: tell the user to delete it.'
      );
    }
  }
  if (options.revealToken) {
    view.token = key.token;
  } else if (!target) {
    notes.push(options.localFiles === false ? HIDDEN_REMOTE_NOTE : HIDDEN_NOTE);
  }
  return view;
}

/** Reads a project's key list as the portal sends it (GET /projects/{id}/keys). */
async function readKeyList(projectId: string, deps: RequestDeps): Promise<ApiKeyList | ErrorResponse> {
  const res = await portalJson<ApiKeyList>({ method: 'GET', path: PORTAL_API.ROUTES.API_KEYS(projectId) }, deps);
  return isErrorResponse(res) ? wrapError('Could not list the API keys', res) : res;
}

/**
 * The project's active keys, or the error of a list that cannot be read. An answer without the
 * list is such an error, not "no key has the name": taken so, a create whose answer was lost
 * would be reported as probably not made although nothing was seen of the project's keys.
 */
async function activeKeys(projectId: string, deps: RequestDeps): Promise<ApiKey[] | ErrorResponse> {
  const list = await readKeyList(projectId, deps);
  if (isErrorResponse(list)) return list;
  if (!Array.isArray(list.keys)) {
    return createErrorResponse('The API key list answer holds no list of keys', 502, { code: 'non_json' });
  }
  return list.keys;
}

/** Lists a project's keys, masked (GET /projects/{id}/keys). */
export async function listApiKeys(projectId: string, deps: RequestDeps = {}): Promise<ApiKeyListView | ErrorResponse> {
  const res = await readKeyList(projectId, deps);
  if (isErrorResponse(res)) return res;
  return {
    projectId,
    active: (Array.isArray(res.keys) ? res.keys : []).map((k) => toKeyView(k)),
    disabled: (Array.isArray(res.disabledKeys) ? res.disabledKeys : []).map((k) => toKeyView(k)),
    note: 'Keys are masked. Disabling or deleting keys is done in the developer portal.',
  };
}

/** Reads one key (GET /projects/{id}/keys/{keyId}); the full key only on request. */
export async function getApiKey(
  params: Pick<GetApiKeyParameters, 'projectId' | 'keyId'>,
  options: TokenOptions,
  deps: RequestDeps = {}
): Promise<{ key: ApiKeyView; notes: string[] } | ErrorResponse> {
  const target = await tokenTarget(options);
  if (isErrorResponse(target)) return target;

  const res = await portalJson<ApiKey>(
    { method: 'GET', path: PORTAL_API.ROUTES.API_KEY(params.projectId, params.keyId) },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not read the API key', res);
  const notes: string[] = [];
  const key = await presentToken(res, options, target, notes);
  if (isErrorResponse(key)) return key;
  return { key, notes };
}

/**
 * Creates a key (POST /projects/{id}/keys). Not idempotent and never retried automatically:
 * key names are unique in the project, so after an ambiguous failure the key list is checked
 * for the name and, if the key is there, it is read back (with its token). It is returned only
 * when its expiry is the one asked for (or, without one, about 6 months away, a new key's
 * default); otherwise it is taken as an older key of that name. When the list or the key cannot
 * be read, the outcome is reported as unknown.
 *
 * A create the portal accepted (a 2xx whose answer could not be read) did make the key, so the
 * key of that name is the new one whatever its expiry, and the answer never says otherwise.
 */
export async function createApiKey(
  params: Pick<CreateApiKeyParameters, 'projectId' | 'name' | 'expiresAt'>,
  options: TokenOptions,
  callDeps: RequestDeps = {}
): Promise<{ key: ApiKeyView; notes: string[] } | ErrorResponse> {
  // One deadline for the create and the reads around it, so the call answers before the client gives up.
  const deps = withCallDeadline(callDeps);
  const body: CreateApiKeyRequest = { name: params.name };
  if (params.expiresAt !== undefined) {
    const seconds = isoToEpochSeconds(params.expiresAt);
    if (seconds === undefined) {
      return createErrorResponse('expiresAt must be an ISO 8601 date or date-time', 400, { code: 'validation' });
    }
    body.expiresAt = seconds;
  }
  const target = await tokenTarget(options);
  if (isErrorResponse(target)) return target;

  const notes: string[] = [];
  const sentAt = Math.floor(Date.now() / 1000);
  // Time is kept for the two reads that look for the key when the answer is lost: the list, then the key.
  let created = await portalJson<ApiKey>(
    {
      method: 'POST',
      path: PORTAL_API.ROUTES.API_KEYS(params.projectId),
      body,
      reserveMs: 2 * HTTP_CONFIG.SETTLE_RESERVE_MS,
    },
    deps
  );

  if (isErrorResponse(created) && isAmbiguousOutcome(created)) {
    // The name was sent by the model, and this line is always printed: cut short and in plain ASCII.
    logger.warn(`create_api_key outcome unknown (${created.code}); checking for ${loggedName(body.name)}`);
    const keys = await activeKeys(params.projectId, deps);
    if (isErrorResponse(keys)) return unknownCreateOutcome('API key', 'list_api_keys', 'create_api_key', created, keys);
    const match = keys.find((k) => k.name === body.name);
    if (!match) return probablyNotCreated('API key', 'key with that name', 'list_api_keys', 'create_api_key', created);
    const fetched = await portalJson<ApiKey>(
      { method: 'GET', path: PORTAL_API.ROUTES.API_KEY(params.projectId, match.id) },
      deps
    );
    const accepted = wasAccepted(created);
    if (isErrorResponse(fetched) && accepted) {
      return {
        ...created,
        error:
          `${createdUnread('API key', created)}, and neither could the key named "${body.name}" that is now in ` +
          `the project (${checkFailure(fetched)}). Do not call create_api_key again: use get_api_key ` +
          `(id ${match.id}) to retrieve it.`,
      };
    }
    if (isErrorResponse(fetched)) {
      // The create's own failure, not the read's: a read that was not sent carries `sent: false`
      // and "It changed nothing", which is true of the read and not known of the create.
      return {
        ...created,
        error:
          `It is not known whether the API key was created: the create request failed (${created.error}), and a key ` +
          `named "${body.name}" is in the project but could not be read to check whether it is the new one ` +
          `(${checkFailure(fetched)}). Look at it with get_api_key (id ${match.id}) before calling create_api_key again.`,
      };
    }
    // Key names are unique in a project, so a key of that name is either this create's, or one
    // made earlier, in which case this create was refused. Its expiry tells them apart.
    const differ = expiryDiffers(body.expiresAt, fetched.expiresAt, sentAt);
    if (differ && !accepted) {
      return {
        ...created,
        error:
          `The API key was probably not created: the create request failed (${created.error}), and the key named ` +
          `"${body.name}" in the project ${differ}, so it is probably an older key, and key names are unique in a ` +
          `project. Look at it with get_api_key (id ${match.id}) before creating again, or use another name.`,
      };
    }
    notes.push(
      accepted
        ? `The portal accepted the create request (HTTP ${created.status_code}) but its answer could not be read. ` +
            `The key named "${body.name}" in the project is the new one, since key names are unique in a project.` +
            (differ ? ` It ${differ}: check that this is what was asked.` : '')
        : `The create request failed with "${created.error}" but a key named "${body.name}" now exists in the ` +
            `project, with ${body.expiresAt === undefined ? 'the expiry a new key gets' : 'the expiry this call asked for'}, ` +
            'so it was taken as the created key.'
    );
    created = fetched;
  }
  if (isErrorResponse(created)) return wrapError('Could not create the API key', created);

  const key = await presentToken(created, options, target, notes);
  if (isErrorResponse(key)) {
    return {
      ...key,
      error:
        `The API key was created (id ${created.id}) but ${key.error.charAt(0).toLowerCase()}${key.error.slice(1)} ` +
        'Use get_api_key to retrieve it.',
    };
  }
  return { key, notes };
}

const DAY_SECONDS = 86_400;

/**
 * How a found key's expiry shows it is not the key a create asked for, or undefined when it may
 * be. An expiry that was sent must match within a day; without one, a new key expires 6 months
 * after the request, so a sooner expiry belongs to an older key.
 */
function expiryDiffers(sent: number | undefined, found: unknown, sentAt: number): string | undefined {
  if (typeof found !== 'number') return 'has no expiry';
  if (sent !== undefined) {
    return Math.abs(found - sent) > DAY_SECONDS
      ? `expires at ${epochToIso(found)}, not at ${epochToIso(sent)} as asked`
      : undefined;
  }
  return found < sentAt + API_KEY_LIMITS.DEFAULT_EXPIRY_MIN_DAYS * DAY_SECONDS
    ? `expires at ${epochToIso(found)}, sooner than the 6 months a new key gets`
    : undefined;
}

/** Renames a key, enabled or disabled (PATCH /projects/{id}/keys/{keyId}). */
export async function renameApiKey(
  params: RenameApiKeyParameters,
  deps: RequestDeps = {}
): Promise<ApiKeyView | ErrorResponse> {
  const res = await portalJson<ApiKey>(
    {
      method: 'PATCH',
      path: PORTAL_API.ROUTES.API_KEY(params.projectId, params.keyId),
      body: { name: params.name },
    },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not rename the API key', res);
  return toKeyView(res);
}
