/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { HTTP_CONFIG, OFFLINE_MAPS_API } from '../config/constants.js';
import type { ErrorResponse } from '../types/index.js';
import { createErrorResponse, defaultTimeoutMs, newRequestId } from './requests.js';
import { errorKind, errorMessage } from './errors.js';
import { logger } from './logger.js';
import { redactSecrets } from '../config/secrets.js';
import { callSignal } from './call-signal.js';

/**
 * HTTP client of the Offline Maps API (api.magiclane.net).
 *
 * Separate from utils/requests.ts because everything differs from the portal: the host, the
 * credentials (an application's API token MAGICLANE_OFFLINE_MAPS_API_KEY and its secret MAGICLANE_OFFLINE_MAPS_SECRET,
 * never the portal secret key MAGICLANE_SECRET_KEY), the error bodies
 * (short plain-text messages, not `{code, message}`) and the rate limits (the portal pacer does
 * not apply). Both go in the `Authorization` header, never in the URL, so they cannot end up in
 * a logged URL.
 */

/** Hooks the tests use to replace the network, the clock and the credentials. */
export interface OfflineDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Base URL override, for tests only; the server always uses OFFLINE_MAPS_API.BASE_URL. */
  baseUrl?: string;
  /** The token: MAGICLANE_OFFLINE_MAPS_API_KEY. */
  apiKey?: string;
  /** The secret: MAGICLANE_OFFLINE_MAPS_SECRET. */
  apiSecret?: string;
  /** The clock, in milliseconds since the epoch. Default: Date.now. */
  now?: () => number;
  /** Cancels the tool call these reads belong to. Default: the signal of the tool call that is running. */
  signal?: AbortSignal;
}

/** Query parameters; undefined values are skipped. */
export type OfflineQuery = Record<string, string | undefined>;

/** Waits `ms` milliseconds. */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The `Authorization` header value the API documents, `Bearer <token>, Secret <secret>`: the
 * application's API token (MAGICLANE_OFFLINE_MAPS_API_KEY) and that application's secret
 * (MAGICLANE_OFFLINE_MAPS_SECRET). The portal secret key (MAGICLANE_SECRET_KEY) is never sent to this
 * API. A config error names the variable that is not set.
 */
export function offlineAuthorization(deps: OfflineDeps = {}): string | ErrorResponse {
  const apiKey = deps.apiKey ?? process.env.MAGICLANE_OFFLINE_MAPS_API_KEY;
  const apiSecret = deps.apiSecret ?? process.env.MAGICLANE_OFFLINE_MAPS_SECRET;
  if (!apiKey || !apiSecret) {
    return createErrorResponse(
      `${!apiKey ? 'MAGICLANE_OFFLINE_MAPS_API_KEY' : 'MAGICLANE_OFFLINE_MAPS_SECRET'} is not set; the offline maps tools need the ` +
        "application's API token (MAGICLANE_OFFLINE_MAPS_API_KEY) and its secret (MAGICLANE_OFFLINE_MAPS_SECRET) in the server configuration.",
      500,
      { code: 'config' }
    );
  }
  return `Bearer ${apiKey}, Secret ${apiSecret}`;
}

/** The full URL of a route with its query. */
export function offlineUrl(route: string, query: OfflineQuery, deps: OfflineDeps = {}): URL {
  const url = new URL((deps.baseUrl ?? OFFLINE_MAPS_API.BASE_URL).replace(/\/+$/, '') + route);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined) url.searchParams.set(k, v);
  }
  return url;
}

/**
 * Turns a failed answer into the error the model sees. The API answers with short plain-text
 * bodies (or none), so the wording comes from the status; the body is added when there is one.
 */
export function describeOfflineFailure(status: number, body: string, headers?: Headers): ErrorResponse {
  // Quote short plain-text bodies ("File Not Found !"), never an HTML error page.
  const trimmed = body.trim();
  const said = trimmed.startsWith('<') ? '' : trimmed.slice(0, 300);
  const suffix = said ? ` The API said: "${said}".` : '';
  switch (status) {
    case 400:
      return createErrorResponse(
        'The Offline Maps API refused the request (400): a wrong or missing capability, map version or file ' +
          `selector, or an unknown content id or country.${suffix}`,
        400,
        { code: 'invalid_parameter' }
      );
    case 401:
      return createErrorResponse(
        'The Offline Maps API refused the request as incomplete (401): it did not find the token ' +
          `(MAGICLANE_OFFLINE_MAPS_API_KEY) or its secret (MAGICLANE_OFFLINE_MAPS_SECRET) in it.${suffix}`,
        401,
        { code: 'config' }
      );
    case 403:
      return createErrorResponse(
        'The Offline Maps API rejected the credentials (403): the API key (MAGICLANE_OFFLINE_MAPS_API_KEY) is invalid, expired ' +
          'or blocked, or the secret (MAGICLANE_OFFLINE_MAPS_SECRET) does not belong to its application. Fix them in the ' +
          'server configuration; never pass them in a tool call.',
        403,
        { code: 'key_invalid' }
      );
    case 404:
      return createErrorResponse(
        `Not found in the Offline Maps API (404): no such map version for this capability, or no such file.${suffix}`,
        404,
        { code: 'not_found' }
      );
    case 429: {
      const retry = Number(headers?.get('retry-after'));
      return createErrorResponse('The Offline Maps API is rate limiting this application (429).', 429, {
        code: 'rate_limited',
        ...(Number.isFinite(retry) && retry > 0 ? { retry_after_seconds: retry } : {}),
      });
    }
    default:
      return createErrorResponse(
        `The Offline Maps API failed (HTTP ${status}).${suffix}`,
        status,
        status >= 500 ? { code: 'internal_error' } : { code: 'non_json' }
      );
  }
}

/**
 * Maps a thrown fetch error (abort, connection failure) to an ErrorResponse.
 *
 * The answer names the kind of error and never carries its message: a header value the HTTP
 * client refuses is printed whole in it, and the Authorization header holds the token and its
 * secret. The message goes to the debug log, with the secrets masked.
 */
export function offlineFetchError(err: unknown, requestId: string): ErrorResponse {
  const name = err instanceof Error ? err.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') {
    return createErrorResponse('The request to the Offline Maps API timed out', 408, {
      code: 'timeout',
      request_id: requestId,
    });
  }
  logger.debug(`Offline Maps API request failed [${requestId}]: ${redactSecrets(errorMessage(err))}`);
  return createErrorResponse(`The Offline Maps API could not be reached (${errorKind(err)}).`, 503, {
    code: 'network',
    request_id: requestId,
  });
}

/** Options of {@link offlineFetch}. */
export interface OfflineFetchOptions {
  headers?: Record<string, string>;
  /** Aborts the request; the caller owns timeouts. */
  signal?: AbortSignal;
  /** The X-Request-Id to send, so that an error after the answer started can quote it. Default: a new one. */
  requestId?: string;
}

/**
 * Sends one GET with the credentials and returns the raw Response (any status) or an
 * ErrorResponse when no answer came. Used directly by downloads, which stream the body.
 */
export async function offlineFetch(
  route: string,
  query: OfflineQuery,
  options: OfflineFetchOptions = {},
  deps: OfflineDeps = {}
): Promise<Response | ErrorResponse> {
  const auth = offlineAuthorization(deps);
  if (typeof auth !== 'string') return auth;
  const requestId = options.requestId ?? newRequestId();
  const url = offlineUrl(route, query, deps);
  const headers: Record<string, string> = {
    Authorization: auth,
    'User-Agent': HTTP_CONFIG.USER_AGENT,
    'X-Request-Id': requestId,
    ...(options.headers ?? {}),
  };

  try {
    return await (deps.fetchImpl ?? fetch)(url, { method: 'GET', headers, signal: options.signal });
  } catch (err) {
    return offlineFetchError(err, requestId);
  }
}

/** Whether a value is an error response. */
function isError(v: unknown): v is ErrorResponse {
  return typeof v === 'object' && v !== null && 'error' in v && 'status_code' in v;
}

/**
 * GETs a JSON route of the Offline Maps API. One automatic retry after a network failure, a
 * timeout or a 5xx (the routes are reads); none after 4xx, and none that HTTP_CONFIG.CALL_BUDGET_MS
 * cannot hold: both attempts and the wait between them end before an MCP client gives up on the call.
 *
 * @template T - Expected shape of the JSON body
 */
export async function offlineJson<T>(
  route: string,
  query: OfflineQuery,
  deps: OfflineDeps = {}
): Promise<T | ErrorResponse> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const deadline = now() + HTTP_CONFIG.CALL_BUDGET_MS;
  // The tool call these reads belong to: cancelled, it gives up the read in flight and sends no other.
  const cancel = deps.signal ?? callSignal();
  for (let attempt = 0; ; attempt++) {
    if (cancel?.aborted) {
      return createErrorResponse('The tool call was cancelled; the Offline Maps API was not asked again.', 499, {
        code: 'cancelled',
      });
    }
    const controller = new AbortController();
    const giveUp = (): void => controller.abort();
    cancel?.addEventListener('abort', giveUp, { once: true });
    const timer = setTimeout(() => controller.abort(), Math.min(defaultTimeoutMs(), Math.max(deadline - now(), 1)));
    let outcome: T | ErrorResponse;
    const requestId = newRequestId();
    try {
      const res = await offlineFetch(
        route,
        query,
        { headers: { Accept: 'application/json' }, signal: controller.signal, requestId },
        deps
      );
      if (isError(res)) {
        outcome = res;
      } else {
        const text = await res.text();
        if (!res.ok) {
          outcome = describeOfflineFailure(res.status, text, res.headers);
        } else {
          try {
            outcome = JSON.parse(text) as T;
          } catch {
            outcome = createErrorResponse('The Offline Maps API answered with a body that is not JSON', 502, {
              code: 'non_json',
            });
          }
        }
      }
    } catch (err) {
      // Reading the body can be aborted by the timeout too.
      outcome = offlineFetchError(err, requestId);
    } finally {
      clearTimeout(timer);
      cancel?.removeEventListener('abort', giveUp);
    }
    // A read given up because the call was cancelled is not waited on and tried again.
    if (cancel?.aborted) continue;

    const retryable =
      isError(outcome) &&
      (outcome.code === 'network' || outcome.code === 'timeout' || outcome.code === 'internal_error');
    const room = deadline - now() - HTTP_CONFIG.RETRY.BACKOFF_MS >= HTTP_CONFIG.MIN_ATTEMPT_MS;
    if (!retryable || attempt >= HTTP_CONFIG.RETRY.MAX_AUTOMATIC_RETRIES || !room) return outcome;
    await sleep(HTTP_CONFIG.RETRY.BACKOFF_MS);
  }
}
