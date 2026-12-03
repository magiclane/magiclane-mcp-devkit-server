/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ErrorResponse, PortalError } from '../types/index.js';
import { API_KEY_LIMITS, ERROR_CONFIG, KEY_HELP_URL, STUDIO_URL } from '../config/constants.js';
import { cutShort, quotedName } from './untrusted-text.js';

/**
 * Turns the portal's `{ code, message, details }` into the sentence the model sees.
 * The portal's `message` may change, so the wording here is keyed on `code`.
 *
 * @param status - HTTP status of the response
 * @param body - The parsed portal error
 * @param requestId - The X-Request-Id this process sent
 * @param retryAfterHint - Seconds from the Retry-After header, used when the body has no retryAfter
 */
export function describePortalError(
  status: number,
  body: PortalError,
  requestId: string,
  retryAfterHint?: number
): ErrorResponse {
  const details = body.details;
  const obj = typeof details === 'object' && details !== null ? (details as Record<string, unknown>) : undefined;
  const base: ErrorResponse = {
    // Never empty: an ErrorResponse with an empty error is not one (isErrorResponse), so a refusal
    // with a code added later and no message would otherwise read as a success.
    error:
      typeof body.message === 'string' && body.message.trim() !== ''
        ? body.message
        : `The portal refused the request (HTTP ${status}${body.code ? `, code "${body.code}"` : ''}) without saying why.`,
    status_code: status,
    code: body.code,
    details,
    request_id: requestId,
  };

  switch (body.code) {
    case 'key_invalid':
      return {
        ...base,
        error:
          'The secret key in MAGICLANE_SECRET_KEY is missing, invalid or revoked. Stop calling the Magic Lane tools ' +
          `until the user fixes the key (create one under CLI & Access at ${KEY_HELP_URL}): the portal counts ` +
          'requests with a bad key and, past its limit, refuses them for a while.',
      };
    case 'key_expired':
      return {
        ...base,
        error:
          'The secret key in MAGICLANE_SECRET_KEY has expired. Stop calling the Magic Lane tools until the user ' +
          `creates a new key under CLI & Access at ${KEY_HELP_URL} and sets it as MAGICLANE_SECRET_KEY.`,
      };
    case 'account_inactive':
      return {
        ...base,
        error: 'The Magic Lane account that owns this secret key is not active. The user must contact Magic Lane.',
      };
    case 'insufficient_scope': {
      const required = typeof obj?.required === 'string' ? obj.required : 'styles:write';
      return {
        ...base,
        error:
          `This secret key lacks the scope "${required}". The user needs a key with ${scopeToPortalLevel(required)} ` +
          `(chosen when the key is created under CLI & Access at ${KEY_HELP_URL}), set as MAGICLANE_SECRET_KEY.`,
      };
    }
    case 'studio_not_allowed':
      return {
        ...base,
        error:
          'Magic Lane Studio is not enabled for this account, so the style tools cannot be used. The projects and ' +
          'API key tools still work if the key has those scopes.',
      };
    case 'template_read_only':
      return {
        ...base,
        error:
          'Templates are read-only. Create a style from the template with create_style (templateId) and change ' +
          'that copy instead.',
      };
    case 'invalid_parameter':
      return { ...base, error: `The portal rejected a query parameter: ${body.message}` };
    case 'offline_maps_not_allowed':
      return {
        ...base,
        error: 'This account does not have offline maps, so offlineMapsKey cannot be set. Send the project without it.',
      };
    case 'project_not_found':
      return {
        ...base,
        error:
          'No such project in this account. Disabled and hidden projects are not visible here (the same answer is ' +
          'given for an unknown id and for a project of another account); list_projects shows the ones that are.',
      };
    case 'api_key_not_found':
      return {
        ...base,
        error: 'No API key with this id in this project; list_api_keys shows the keys of the project.',
      };
    case 'project_limit_reached':
      return {
        ...base,
        error:
          `The account's plan allows no more projects${obj?.max !== undefined ? ` (max ${obj.max})` : ''}. ` +
          'Projects cannot be disabled or deleted through this API; that is done in the developer portal.',
      };
    case 'name_taken':
      return {
        ...base,
        error:
          'That name is already used (project names are unique in the account, API key names in the project). ' +
          'Choose another name, or use the existing one: list_projects or list_api_keys shows it.',
      };
    case 'api_key_limit_reached':
      return {
        ...base,
        error:
          `This project already has ${API_KEY_LIMITS.MAX_PER_PROJECT} active API keys, the most it can have. ` +
          'Disabled keys do not count: tell the user to disable a key in the developer portal to free a place ' +
          '(this API cannot disable or delete keys), or put the new key in another project.',
      };
    case 'api_key_not_created':
      return {
        ...base,
        error:
          'The API key was not created: the key service refused the request or failed. A project can have at ' +
          `most ${API_KEY_LIMITS.MAX_PER_PROJECT} active API keys, and disabled keys do not count: if ` +
          'list_api_keys shows that many active keys for this project, that is why, and trying again will not ' +
          'help. Tell the user: disabling a key in the developer portal frees a place (this API cannot disable ' +
          'or delete keys), or the key goes in another project. With fewer active keys the key service failed: ' +
          'try create_api_key again later.',
      };
    case 'invalid_request':
      return {
        ...base,
        error: obj?.field
          ? `The portal rejected field "${obj.field}": ${body.message}${ruleSuffix(obj)}`
          : `The portal rejected the request: ${body.message}`,
      };
    case 'invalid_json':
      return { ...base, error: `The portal could not read the body: ${body.message}` };
    case 'invalid_style':
      return { ...base, error: describeInvalidStyle(obj) + ' Nothing was saved.' };
    case 'style_not_found':
      return {
        ...base,
        error:
          'No style with this id exists in your account (the same answer is given for a style of another account).',
      };
    case 'template_not_found':
      return {
        ...base,
        error:
          'No template with this id exists. templateId must be a template id from list_templates, not one of your ' +
          'own styles; to copy a style, get_style it and create_style with its data.',
      };
    case 'not_found':
      return { ...base, error: `The portal has no such endpoint (${body.message}); the id is probably not a UUID.` };
    case 'method_not_allowed':
      return { ...base, error: `Method not allowed by the portal: ${body.message}` };
    case 'conflict': {
      const current = typeof obj?.version === 'string' ? obj.version : undefined;
      return {
        ...base,
        current_version: current,
        error:
          'The style was changed since it was read (often saved in Studio). Read it again with get_style, check what ' +
          `changed, and resend with baseVersion "${current ?? '<current version>'}". Nothing was saved.`,
      };
    }
    case 'payload_too_large':
      return { ...base, error: `The request body is over the portal's limit (${obj?.maxBytes ?? 'unknown'} bytes).` };
    case 'rate_limited': {
      const retryAfter = numberOr(obj?.retryAfter, retryAfterHint ?? 60);
      return {
        ...base,
        retry_after_seconds: retryAfter,
        error:
          `The account is over the portal's rate limit (120 reads or 30 writes per minute across all its keys). ` +
          waitAdvice(retryAfter),
      };
    }
    case 'too_many_failed_attempts': {
      const retryAfter = numberOr(obj?.retryAfter, retryAfterHint ?? 60);
      return {
        ...base,
        retry_after_seconds: retryAfter,
        error:
          'The secret key in MAGICLANE_SECRET_KEY is missing, invalid or revoked, and this IP has sent too many ' +
          `requests with such a key, so the portal refuses them for about ${retryAfter} seconds. A valid key is ` +
          'never refused by that limit, so waiting does not help: stop calling the Magic Lane tools until the user ' +
          `fixes the key (create one under CLI & Access at ${KEY_HELP_URL}).`,
      };
    }
    case 'internal_error': {
      const rid = typeof obj?.requestId === 'string' ? obj.requestId : requestId;
      return {
        ...base,
        request_id: rid,
        error: `The portal hit an internal error. Quote request id "${rid}" to Magic Lane support.`,
      };
    }
    case 'build_failed':
      if (typeof details === 'string' && details.length > 0) {
        return {
          ...base,
          // The build log can run to megabytes: it is cut here as in the sentence.
          details: truncate(details),
          error:
            'The portal could not build the .style file from this style. What it reported: ' +
            truncate(details) +
            ' Fix the style (update_style) before downloading again.',
        };
      }
      return {
        ...base,
        error: `The .style file could not be built: ${body.message} Retrying later may help.`,
      };
    case 'build_timeout':
      return {
        ...base,
        error: 'Building the .style file took more than 10 s on the portal. Try the download again later.',
      };
    default:
      return base;
  }
}

/** How much of a schema rule's arguments is shown, in characters. */
const MAX_RULE_ARGS = 200;

/**
 * A name from the portal's `invalid_style` details, for a sentence. It is a property name or a
 * rule name, and a property name comes from the style that was sent, which may hold what other
 * people wrote: quoted, cut short and without hidden characters. "?" when the portal gave none.
 */
function named(value: unknown): string {
  return quotedName(typeof value === 'string' ? value : value === undefined ? '?' : JSON.stringify(value));
}

/**
 * Renders the portal's `invalid_style` details as one sentence. The portal returns
 * only the first failing JSON Schema keyword and no path, so the sentence points the
 * model at validate_style for the full list.
 */
export function describeInvalidStyle(details: Record<string, unknown> | undefined): string {
  const keyword = details?.keyword;
  const args = (details?.args ?? {}) as Record<string, unknown>;
  let what: string;
  switch (keyword) {
    case 'required':
      what = `the style is missing the required section or property ${named(args.missing)}`;
      break;
    case 'additionalProperties':
      what = `the style has an unknown property ${named(args.property ?? args.additionalProperty)}`;
      break;
    case 'type':
      what = `a value has the wrong type (expected ${args.type ?? '?'})`;
      break;
    case 'enum':
      what = `a value is not one of the allowed values${args.allowed ? ` (${JSON.stringify(args.allowed)})` : ''}`;
      break;
    case undefined:
      what = 'the style does not match the style schema';
      break;
    default:
      what =
        `the style fails the schema rule ${named(keyword)}` +
        (Object.keys(args).length ? ` (${cutShort(JSON.stringify(args), MAX_RULE_ARGS)})` : '');
  }
  return (
    `The style does not match the style schema: ${what}. The portal reports only the first problem; ` +
    'run validate_style on the document to see all of them with their paths.'
  );
}

/** The things the API cannot do, for tool descriptions and server instructions. */
export const NOT_POSSIBLE_HERE =
  'Publishing, reverting and deleting styles, previews, thumbnails and privacy settings are Studio actions ' +
  `(${STUDIO_URL}) and are not available through these tools; a save here only saves.`;

/**
 * Names the portal category and level that grant a scope, as the key form in the developer
 * portal shows them (External API v1 reference, Scopes).
 */
export function scopeToPortalLevel(scope: string): string {
  const [area, access] = scope.split(':');
  const category =
    area === 'styles' ? 'Studio' : area === 'projects' ? 'Projects' : area === 'api_keys' ? 'API keys' : area;
  const level = access === 'write' ? 'Read & write' : access === 'read' ? 'Read' : access;
  return `"${category}: ${level}"`;
}

/** What a validation error adds about the rule that was broken, such as its limits or the latest allowed expiry. */
function ruleSuffix(obj: Record<string, unknown>): string {
  if (obj.field === 'expiresAt' && typeof obj.max === 'number') {
    return ` (latest allowed expiry: ${new Date(obj.max * 1000).toISOString()})`;
  }
  if (obj.min !== undefined && obj.max !== undefined) return ` (${obj.min}-${obj.max} characters)`;
  if (obj.min !== undefined) return ` (min ${obj.min} characters)`;
  if (obj.max !== undefined) return ` (max ${obj.max} characters)`;
  if (obj.maxItems !== undefined) return ` (max ${obj.maxItems} items)`;
  if (Array.isArray(obj.allowed)) return ` (allowed: ${obj.allowed.join(', ')})`;
  return '';
}

/**
 * What to do after an answer that names a wait, as a sentence. A wait of 0 is the server saying
 * the request can be sent again at once, which "Wait 0 seconds" would say badly.
 *
 * @param seconds - The wait the answer names
 */
export function waitAdvice(seconds: number): string {
  return seconds > 0 ? `Wait ${seconds} seconds before calling again.` : 'It can be called again now.';
}

/** `v` when it is a positive number, else the fallback. */
function numberOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

/** A text cut to ERROR_CONFIG.MAX_DETAILS_LENGTH, with a suffix when cut. */
function truncate(s: string): string {
  return s.length > ERROR_CONFIG.MAX_DETAILS_LENGTH
    ? s.slice(0, ERROR_CONFIG.MAX_DETAILS_LENGTH) + ERROR_CONFIG.TRUNCATION_SUFFIX
    : s;
}
