/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomBytes } from 'node:crypto';
import { HTTP_CONFIG, STYLES_API } from '../config/constants.js';
import type { ErrorResponse } from '../types/index.js';
import { isPortalError } from '../types/index.js';
import { describePortalError, waitAdvice } from './portal-errors.js';
import { rateLimiter, RateBudgetError } from './rate-limiter.js';
import type { RateClass, RateLimiter } from './rate-limiter.js';
import { logger } from './logger.js';
import { errorKind, errorMessage } from './errors.js';
import { redactSecrets } from '../config/secrets.js';
import { callSignal } from './call-signal.js';

/** HTTP methods the Styles Access API uses. */
export type PortalMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';

/** One outgoing portal request. */
export interface PortalRequest {
  method: PortalMethod;
  /** Route relative to the base URL, e.g. `/styles/{id}`. */
  path: string;
  /** Query string parameters; undefined values are skipped. */
  query?: Record<string, string | undefined>;
  /** JSON body (POST, PUT, PATCH). */
  body?: unknown;
  /** Override of the per-request timeout in milliseconds. */
  timeoutMs?: number;
  /**
   * Time to keep free of the call's time after this request, for a read that settles its
   * outcome (a save that is read back). An attempt's timeout ends that long before the call's
   * deadline, and no retry or 429 wait is started that would use it.
   */
  reserveMs?: number;
}

/** A successful binary download. */
export interface BinaryResponse {
  bytes: Uint8Array;
  contentType: string;
  /** Filename from `Content-Disposition`, when present. */
  filename?: string;
}

/** Hooks the tests use to replace the network and the clock. */
export interface RequestDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Base URL override, for tests only; the server always uses STYLES_API.BASE_URL. */
  baseUrl?: string;
  secretKey?: string;
  /** Pacer to use instead of the process-wide one. */
  limiter?: RateLimiter;
  /** The clock, in milliseconds since the epoch. Default: Date.now. */
  now?: () => number;
  /**
   * When the tool call these requests belong to must have answered, on the clock above. A tool
   * that makes several requests (a create and the reads around it) sets it once with
   * {@link withCallDeadline}; each request then gets what is left, and one that has no time
   * left is not sent. Without it every request has a budget of its own.
   */
  deadline?: number;
  /**
   * Cancels the tool call these requests belong to. Default: the signal of the tool call that
   * is running ({@link callSignal}), which an MCP client aborts by cancelling the call, or by
   * disconnecting from the HTTP server.
   */
  signal?: AbortSignal;
}

/** The signal that cancels the tool call these requests belong to, when it has one. */
function cancelSignal(deps: RequestDeps): AbortSignal | undefined {
  return deps.signal ?? callSignal();
}

/**
 * The error of a request that a cancelled tool call no longer makes. Nobody waits for the
 * answer of such a call; the error ends it without another request to the portal.
 *
 * @param sent - False when the request never went out; true for a read that was given up
 */
function callCancelled(sent: boolean): ErrorResponse {
  return sent
    ? createErrorResponse('The tool call was cancelled while it read from the portal.', 499, { code: 'cancelled' })
    : createErrorResponse('The tool call was cancelled, so the request was not sent. It changed nothing.', 499, {
        code: 'cancelled',
        sent: false,
      });
}

/**
 * The same dependencies with one deadline for a whole tool call: HTTP_CONFIG.CALL_BUDGET_MS from
 * now, or the deadline already set when the caller's caller set one. Every request made with
 * the result shares that time, so the call answers before an MCP client's 60 s timeout however
 * many requests it makes.
 *
 * @param deps - The dependencies of the call
 */
export function withCallDeadline(deps: RequestDeps = {}): RequestDeps {
  return { ...deps, deadline: deps.deadline ?? (deps.now ?? Date.now)() + HTTP_CONFIG.CALL_BUDGET_MS };
}

/** The error of a request that was not sent because the tool call's time was used up (see RequestDeps.deadline). */
function notSent(): ErrorResponse {
  return createErrorResponse(
    `The request was not sent: this tool call had no time left for it (a call ends within ${HTTP_CONFIG.CALL_BUDGET_MS / 1000} ` +
      'seconds). It changed nothing.',
    408,
    { code: 'timeout', sent: false }
  );
}

// ---------------------------------------------------------------------------
// Configuration readers
//
// Read from `process.env` per call rather than from config/env.ts so the HTTP
// helpers can be imported (and unit-tested) without triggering the startup
// validation of the whole environment.
// ---------------------------------------------------------------------------

/**
 * HTTP_TIMEOUT_SECONDS in milliseconds, or the default; read per call. Never more than
 * HTTP_CONFIG.CALL_BUDGET_MS: a request ends within the time a call may take in all, and a
 * very large value would overflow Node's timers (a timeout that fires at once, or one that throws).
 */
export function defaultTimeoutMs(): number {
  const seconds = Number(process.env.HTTP_TIMEOUT_SECONDS);
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : HTTP_CONFIG.DEFAULT_TIMEOUT_SECONDS * 1000;
  return Math.min(ms, HTTP_CONFIG.CALL_BUDGET_MS);
}

/**
 * The timeout a request uses, for the startup log: HTTP_TIMEOUT_SECONDS capped as in
 * {@link defaultTimeoutMs}, saying so when the setting is larger.
 *
 * @param seconds - HTTP_TIMEOUT_SECONDS as config/env.ts read it
 */
export function timeoutSummary(seconds: number): string {
  const most = HTTP_CONFIG.CALL_BUDGET_MS / 1000;
  return seconds > most
    ? `${most} seconds (HTTP_TIMEOUT_SECONDS is ${seconds}; at most ${most} is used)`
    : `${seconds} seconds`;
}

/** The Styles Access API host: the constant from config/constants.ts (tests inject their own). */
function baseUrl(deps: RequestDeps): string {
  return (deps.baseUrl ?? STYLES_API.BASE_URL).replace(/\/+$/, '');
}

/** The secret key of a request: the test override, or MAGICLANE_SECRET_KEY. */
function secretKey(deps: RequestDeps): string | undefined {
  return deps.secretKey ?? process.env.MAGICLANE_SECRET_KEY;
}

/** Waits `ms` milliseconds. */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

/**
 * Creates a new ErrorResponse with a message and HTTP status code.
 */
export function createErrorResponse(
  error_message: string,
  status_code: number,
  extra: Partial<ErrorResponse> = {}
): ErrorResponse {
  return { error: error_message, status_code, ...extra };
}

/**
 * Wraps an error with a contextual prefix, keeping its code and details.
 */
export function wrapError(prefix: string, err: ErrorResponse): ErrorResponse {
  return { ...err, error: `${prefix}: ${err.error}`, status_code: err.status_code || 500 };
}

/**
 * Maps a thrown fetch error to an ErrorResponse (timeout, connection failure, other).
 */
export function handleFetchError(err: unknown, requestId?: string): ErrorResponse {
  const name = err instanceof Error ? err.name : '';
  const message = errorMessage(err);

  if (name === 'AbortError' || name === 'TimeoutError') {
    return createErrorResponse('The request to the Magic Lane portal timed out', 408, {
      code: 'timeout',
      request_id: requestId,
    });
  }
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|fetch failed|network/i.test(message)) {
    return createErrorResponse('The Magic Lane portal could not be reached', 503, {
      code: 'network',
      request_id: requestId,
    });
  }
  // The message of any other error may quote the request: a header value the HTTP client
  // refuses is printed whole, and the Authorization header holds the secret key. So the message
  // goes to the log with the secrets masked, and the answer names only the kind of error.
  logger.error(`Unexpected error calling the portal [${requestId ?? 'no request id'}]: ${redactSecrets(message)}`);
  return createErrorResponse(
    `Unexpected error while calling the Magic Lane portal (${errorKind(err)}); the server log has the cause.`,
    500,
    { request_id: requestId }
  );
}

/** Generates a short request id for the `X-Request-Id` header. */
export function newRequestId(): string {
  return `${HTTP_CONFIG.REQUEST_ID_PREFIX}-${randomBytes(6).toString('hex')}`;
}

/** Parses a response body as JSON, tolerant of a BOM; returns null when it is not JSON. */
export async function parseJsonLenient(text: string): Promise<unknown | null> {
  let t = text;
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  t = t.trim();
  if (t === '') return null;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return null;
  }
}

/** Extracts the `filename` (or RFC 5987 `filename*`) from a Content-Disposition header. */
export function filenameFromContentDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = /filename\*=(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through to the plain filename */
    }
  }
  const plain = /filename="([^"]+)"/.exec(header) ?? /filename=([^;]+)/.exec(header);
  return plain ? plain[1].trim() : undefined;
}

// ---------------------------------------------------------------------------
// Retry policy
// ---------------------------------------------------------------------------

function rateClass(method: PortalMethod): RateClass {
  return method === 'GET' ? 'read' : 'write';
}

/** Whether an infrastructure failure (500 / non-JSON / network / timeout) may be retried once. */
function retryableOnFailure(method: PortalMethod): boolean {
  // POST /styles is not idempotent: a retry after a timeout creates a duplicate style.
  // The create service does list-before-retry itself.
  return method !== 'POST';
}

/** Builds the error the model sees when a 429 cannot be waited out inside the call. */
function tooLongToWait(err: ErrorResponse): ErrorResponse {
  return {
    ...err,
    error:
      `${err.error} (This tool waits at most ${HTTP_CONFIG.RETRY.MAX_RETRY_AFTER_WAIT_S} s inside one call, and ` +
      `never past the ${HTTP_CONFIG.CALL_BUDGET_MS / 1000} s a call may take in all.)`,
  };
}

// ---------------------------------------------------------------------------
// Core
// ---------------------------------------------------------------------------

/**
 * One HTTP answer. `text` is the body as text, except for a successful binary download,
 * whose body is in `bytes` instead (and `text` is empty).
 */
interface RawResult {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  bytes?: Uint8Array;
}

/** Sends one attempt of a portal request, with the secret key and the request id. */
async function send(
  req: PortalRequest,
  requestId: string,
  accept: 'json' | 'binary',
  deps: RequestDeps,
  timeoutMs: number
): Promise<RawResult | ErrorResponse> {
  const key = secretKey(deps);
  if (!key) {
    return createErrorResponse('MAGICLANE_SECRET_KEY is not set', 500, { code: 'config' });
  }

  const url = new URL(baseUrl(deps) + req.path);
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, v);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = deps.fetchImpl ?? fetch;
  // A cancelled call gives up a read at once. A write that has been sent is left to finish:
  // cut off, it could no longer be known to have landed or not, and it costs nothing to wait for.
  const cancel = req.method === 'GET' ? cancelSignal(deps) : undefined;
  const giveUp = (): void => controller.abort();
  cancel?.addEventListener('abort', giveUp, { once: true });

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: accept === 'json' ? 'application/json' : 'application/octet-stream, application/json',
      'User-Agent': HTTP_CONFIG.USER_AGENT,
      'X-Request-Id': requestId,
    };
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: req.method,
        headers,
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (cancel?.aborted) return callCancelled(true);
      return handleFetchError(err, requestId);
    }

    // The answer has started, so the request reached the portal: a body that breaks off now is
    // a lost answer to a request that may have done its work, never an unexplained error.
    try {
      const contentType = res.headers.get('content-type') ?? '';
      if (res.ok && accept === 'binary' && !/json/i.test(contentType)) {
        return {
          status: res.status,
          ok: true,
          headers: res.headers,
          text: '',
          bytes: new Uint8Array(await res.arrayBuffer()),
        };
      }
      return { status: res.status, ok: res.ok, headers: res.headers, text: await res.text() };
    } catch (err) {
      if (cancel?.aborted) return callCancelled(true);
      return answerBrokeOff(err, res.status, requestId);
    }
  } finally {
    clearTimeout(timeout);
    cancel?.removeEventListener('abort', giveUp);
  }
}

/**
 * The error for an answer that started (its status arrived) and then broke off: a timeout,
 * or the connection closing mid-body. Either way the request reached the portal, so for a
 * write the outcome is unknown; the code says so (`timeout` or `network`).
 */
function answerBrokeOff(err: unknown, status: number, requestId: string): ErrorResponse {
  const name = err instanceof Error ? err.name : '';
  const timedOut = name === 'AbortError' || name === 'TimeoutError';
  return createErrorResponse(
    `The portal's answer (HTTP ${status}) ${timedOut ? 'did not arrive in time' : 'broke off'} after it had started`,
    timedOut ? 408 : 503,
    { code: timedOut ? 'timeout' : 'network', request_id: requestId }
  );
}

/** A `Retry-After` given as a date: the one format HTTP still writes, "Fri, 27 Nov 2026 10:00:07 GMT". */
const HTTP_DATE = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * The wait a `Retry-After` header asks for, in seconds; undefined when it names none. The
 * header holds a number of seconds, 0 included ("send it again now"), or the date to wait for,
 * of which a date already past is 0 as well.
 *
 * @param headers - The headers of the answer
 * @param nowMs - The time the answer is read at, which a date is measured from
 */
function retryAfterSeconds(headers: Headers, nowMs: number): number | undefined {
  const value = (headers.get('retry-after') ?? '').trim();
  // Up to nine digits: a longer run is no wait anyone means, and as a number it is not finite.
  if (/^\d{1,9}$/.test(value)) return Number(value);
  if (!HTTP_DATE.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/**
 * Classifies a non-2xx response. JSON bodies with the portal's `{code, message}`
 * shape get the model-facing wording from portal-errors.ts. Anything else (HTML from the web
 * server, JSON in another shape, an unhandled server error, a host that is down or deploying)
 * comes from a server in front of the portal, and is read by its status:
 * - 429: `rate_limited`, with the wait its `Retry-After` names (60 s when it names none), so it
 *   is waited out like the portal's own;
 * - 408: `timeout`: that server gave up waiting, which says nothing about what the portal did,
 *   so it is handled like a request that timed out here;
 * - any other 4xx: a `non_json` refusal that is not retried;
 * - any other status: `non_json`, the service being unavailable.
 */
async function classifyFailure(raw: RawResult, requestId: string, nowMs: number): Promise<ErrorResponse> {
  const body = await parseJsonLenient(raw.text);
  if (isPortalError(body)) {
    // The portal sends the wait in the body and in Retry-After; the header is the fallback.
    return describePortalError(raw.status, body, requestId, retryAfterSeconds(raw.headers, nowMs));
  }
  if (raw.status === 429) {
    const wait = retryAfterSeconds(raw.headers, nowMs) ?? 60;
    return createErrorResponse(
      "A web server or proxy in front of the portal, not the portal's API, answered that too many requests were " +
        `sent (HTTP 429). The request was not carried out. ${waitAdvice(wait)}`,
      429,
      { code: 'rate_limited', retry_after_seconds: wait, request_id: requestId }
    );
  }
  if (raw.status === 408) {
    return createErrorResponse(
      "A web server or proxy in front of the portal, not the portal's API, gave up waiting (HTTP 408)",
      408,
      { code: 'timeout', request_id: requestId }
    );
  }
  if (raw.status >= 400 && raw.status < 500) {
    // Not the portal's own answer, but a refusal all the same: a web server or proxy in front
    // of it turned the request away, so it was not carried out and sending it again would be
    // refused again.
    return createErrorResponse(
      `The request was refused (HTTP ${raw.status}) by a web server or proxy in front of the portal, not by the ` +
        `portal's API: the answer is not in the portal's error format. ${refusalHint(raw.status)}It was not ` +
        'carried out, and sending it again unchanged would be refused the same way.',
      raw.status,
      { code: 'non_json', request_id: requestId }
    );
  }
  return createErrorResponse(`The styles service is unavailable (HTTP ${raw.status}, non-JSON response).`, raw.status, {
    code: 'non_json',
    request_id: requestId,
  });
}

/** What a 4xx from a server in front of the portal most likely means, as a sentence; "" when the status says it all. */
function refusalHint(status: number): string {
  switch (status) {
    case 401:
    case 403:
      return 'That server did not let the request through; this is not the portal judging the secret key. ';
    case 404:
      return `${STYLES_API.BASE_URL} may not serve the Styles Access API. `;
    case 413:
      return 'The request body is larger than that server accepts; a smaller style or image may pass. ';
    default:
      return '';
  }
}

/**
 * Sends one request to the Styles Access API and returns the parsed JSON body or an
 * ErrorResponse. Applies: local rate pacing, `X-Request-Id`, bearer auth, the lenient
 * JSON parse, the portal error vocabulary, one automatic retry on infrastructure
 * failures (never for POST), and one wait-and-retry on 429.
 *
 * @template T - Expected shape of the JSON body
 */
export async function portalJson<T>(req: PortalRequest, deps: RequestDeps = {}): Promise<T | ErrorResponse> {
  const result = await portalRaw(req, 'json', deps);
  if (isErrorResponseLike(result)) return result;
  const body = await parseJsonLenient(result.text);
  if (body === null) {
    // A 2xx: the portal did the work, only its answer cannot be read (isAmbiguousOutcome).
    return createErrorResponse(
      `The portal accepted the request (HTTP ${result.status}) but its answer was empty or not JSON`,
      result.status,
      { code: 'non_json' }
    );
  }
  return body as T;
}

/**
 * Sends one GET to the Styles Access API and returns the body as bytes (JSON bodies
 * are returned as text bytes too, so a JSON download works through the same path).
 */
export async function portalBinary(
  req: PortalRequest,
  deps: RequestDeps = {}
): Promise<BinaryResponse | ErrorResponse> {
  const result = await portalRaw(req, 'binary', deps);
  if (isErrorResponseLike(result)) return result;
  const bytes = result.bytes ?? new TextEncoder().encode(result.text);
  return {
    bytes,
    contentType: result.headers.get('content-type') ?? 'application/octet-stream',
    filename: filenameFromContentDisposition(result.headers.get('content-disposition')),
  };
}

/** Whether a raw result is an error response. */
function isErrorResponseLike(v: RawResult | ErrorResponse): v is ErrorResponse {
  return 'error' in v;
}

/** A failure after which a write may or may not have landed on the portal. */
export type AmbiguousOutcome = ErrorResponse & { code: 'timeout' | 'network' | 'non_json' | 'internal_error' };

/**
 * True for the failures after which a write may or may not have landed: no answer, or one
 * that broke off (timeout, network); a 5xx, the portal's own `internal_error` included, since
 * the portal can fail after it has saved, while it builds its answer; or a 2xx whose body could
 * not be read, after which the write did land. Creates are never retried; after such a failure
 * the services look the new item up by name, and saves read the style back.
 */
export function isAmbiguousOutcome(err: ErrorResponse): err is AmbiguousOutcome {
  // A request that was never sent has an outcome: nothing happened.
  if (err.sent === false) return false;
  if (err.code === 'timeout' || err.code === 'network' || err.code === 'internal_error') return true;
  return err.code === 'non_json' && (err.status_code >= 500 || (err.status_code >= 200 && err.status_code < 300));
}

/**
 * Whether the portal accepted the request: a 2xx whose answer could not be read. The work was
 * done, so after such a create the item exists, whatever a check afterwards shows.
 */
export function wasAccepted(err: ErrorResponse): boolean {
  return err.status_code >= 200 && err.status_code < 300;
}

/** What is said of a create the portal accepted but whose answer could not be read. */
export function createdUnread(item: string, created: ErrorResponse): string {
  return `The ${item} was created: the portal accepted the request (HTTP ${created.status_code}), but its answer could not be read`;
}

/**
 * What the failure of a check said, for a sentence about a write whose outcome is not known. A
 * check that was not sent says of itself "It changed nothing", which must not be read as said
 * of the write.
 */
export function checkFailure(check: ErrorResponse): string {
  return check.sent === false ? 'it was not sent: this tool call had no time left for it' : check.error;
}

/**
 * The error of a create whose answer was lost and whose check failed as well. The request may
 * or may not have landed, and the look for the new item got no answer either, so nothing is
 * known about it. The model is told to look before it creates again.
 *
 * @param item - What was being created ("style", "project", "API key")
 * @param listTool - The tool that shows whether the item exists
 * @param createTool - The tool the model would otherwise call again
 * @param created - The failure of the create request; its code and status are kept
 * @param check - The failure of the check that followed
 */
export function unknownCreateOutcome(
  item: string,
  listTool: string,
  createTool: string,
  created: AmbiguousOutcome,
  check: ErrorResponse
): ErrorResponse {
  if (wasAccepted(created)) {
    return {
      ...created,
      error:
        `${createdUnread(item, created)}, and neither could the check that followed (${checkFailure(check)}). Do not call ` +
        `${createTool} again: call ${listTool} and look for the name to find the new ${item}.`,
    };
  }
  return {
    ...created,
    error:
      `It is not known whether the ${item} was created. The create request failed (${created.error}), and so did ` +
      `the check that followed (${checkFailure(check)}). Call ${listTool} and look for the name before calling ` +
      `${createTool} again.`,
  };
}

/**
 * The error of a create whose answer was lost, after a check that found no such item. It was
 * probably not created, but that is never said as certain: a request still being processed
 * when the list was read, or a clock that is off, can hide the new item, and a second create
 * could leave a duplicate that this API cannot delete.
 *
 * @param item - What was being created ("style", "project", "API key")
 * @param where - What was looked for, after "no": "style with that name that was not there before the request"
 * @param listTool - The tool that shows whether the item exists
 * @param createTool - The tool the model would otherwise call again
 * @param created - The failure of the create request; its code and status are kept
 */
export function probablyNotCreated(
  item: string,
  where: string,
  listTool: string,
  createTool: string,
  created: AmbiguousOutcome
): ErrorResponse {
  if (wasAccepted(created)) {
    return {
      ...created,
      error:
        `${createdUnread(item, created)}, and no ${where} was in the list read just after: it may take a moment ` +
        `to appear. Do not call ${createTool} again: call ${listTool} and look for the name to find the new ${item}.`,
    };
  }
  return {
    ...created,
    error:
      `The ${item} was probably not created: the create request failed (${created.error}), and no ${where} was ` +
      `in the list read just after. A request still being processed, or a clock that is off, can hide a new ` +
      `${item}, so call ${listTool} once more and look for the name before calling ${createTool} again.`,
  };
}

/** One portal request with pacing, a retry where allowed and the 429 wait, within the call budget. */
async function portalRaw(
  req: PortalRequest,
  accept: 'json' | 'binary',
  deps: RequestDeps
): Promise<RawResult | ErrorResponse> {
  const sleep = deps.sleep ?? defaultSleep;
  const kind = rateClass(req.method);
  const limiter = deps.limiter ?? rateLimiter;
  // The whole request, pacing and retries included, has to end before an MCP client gives up
  // on the tool call (HTTP_CONFIG.CALL_BUDGET_MS).
  const now = deps.now ?? Date.now;
  // A tool call that makes several requests gives them one deadline between them.
  const deadline = Math.min(now() + HTTP_CONFIG.CALL_BUDGET_MS, deps.deadline ?? Infinity);
  /** The time this request may still use: what is left of the call, less what it keeps free. */
  const left = (): number => deadline - now() - (req.reserveMs ?? 0);
  /** Whether another attempt can still start after waiting `waitMs`. */
  const roomFor = (waitMs: number): boolean => left() - waitMs >= HTTP_CONFIG.MIN_ATTEMPT_MS;
  /** Takes a pacing slot for a retry, which counts against the portal's limit like any request. */
  const slotForRetry = (): Promise<boolean> =>
    limiter.tryAcquire(kind, Math.max(left() - HTTP_CONFIG.MIN_ATTEMPT_MS, 0), sleep);
  /** Whether the tool call was cancelled: it then sends nothing more, a retry included. */
  const cancel = cancelSignal(deps);
  const gone = (): boolean => cancel?.aborted === true;
  /**
   * A slot for sending the request again, for a call that still runs. The wait for the slot can
   * be long, so the call is looked at before it and after it: cancelled meanwhile, it does not
   * send.
   */
  const slotIfRunning = async (): Promise<boolean> => !gone() && (await slotForRetry()) && !gone();

  // The call's shared time is used up by earlier requests: a first attempt is not started with
  // a timeout too short to succeed, and no pacing slot is taken for it.
  if (!roomFor(0)) return notSent();
  // A call that is cancelled already sends nothing, and takes no pacing slot for it.
  if (gone()) return callCancelled(false);
  try {
    // The pacing wait is part of the call's time: a slot that comes too late to leave an
    // attempt its time is not waited for.
    const waited = await limiter.acquire(kind, sleep, left() - HTTP_CONFIG.MIN_ATTEMPT_MS);
    if (waited > 0) logger.info(`Paced ${kind} request by ${waited} ms to stay under the portal's rate limit`);
  } catch (err) {
    if (err instanceof RateBudgetError) {
      const seconds = Math.ceil(err.waitMs / 1000);
      return createErrorResponse(
        `This process has used its local ${kind} budget for the minute; wait ${seconds} seconds before calling again.`,
        429,
        { code: 'rate_limited', retry_after_seconds: seconds }
      );
    }
    throw err;
  }
  // After the pacing wait, which can be long: a call cancelled meanwhile sends nothing.
  if (gone()) return callCancelled(false);

  let attempt = 0;
  let waited429 = false;

  // Every pass returns or continues; each `continue` either raises `attempt` (capped by
  // MAX_AUTOMATIC_RETRIES, after which the retry branches return) or uses the single 429
  // wait, so the loop ends after at most MAX_AUTOMATIC_RETRIES + 2 requests.
  for (;;) {
    const requestId = newRequestId();
    logger.debug(`${req.method} ${req.path} [${requestId}] attempt ${attempt + 1}`);
    // An attempt gets its own timeout, or what is left of the budget when that is less.
    const timeoutMs = Math.min(req.timeoutMs ?? defaultTimeoutMs(), Math.max(left(), 1));
    const raw = await send(req, requestId, accept, deps, timeoutMs);

    // Network / timeout / config
    if (isErrorResponseLike(raw)) {
      if (raw.code === 'config' || raw.code === 'cancelled') return raw;
      if (
        retryableOnFailure(req.method) &&
        attempt < HTTP_CONFIG.RETRY.MAX_AUTOMATIC_RETRIES &&
        roomFor(HTTP_CONFIG.RETRY.BACKOFF_MS)
      ) {
        await sleep(HTTP_CONFIG.RETRY.BACKOFF_MS);
        if (await slotIfRunning()) {
          attempt++;
          continue;
        }
      }
      return withAttempts(raw, attempt);
    }

    if (raw.ok) return raw;

    const err = await classifyFailure(raw, requestId, now());

    // 429: wait exactly retryAfter once, when it fits in a tool call.
    if (raw.status === 429 && err.code === 'rate_limited' && !waited429) {
      // rate_limited always carries a wait: 60 s when neither the portal nor a server in front of it
      // names one, and 0 when the header says the request can be sent again at once.
      const s = Number(err.retry_after_seconds);
      if (s >= 0 && s <= HTTP_CONFIG.RETRY.MAX_RETRY_AFTER_WAIT_S && roomFor(s * 1000)) {
        waited429 = true;
        logger.warn(`Portal rate limit hit; waiting ${s} s before one retry`);
        await sleep(s * 1000);
        if (await slotIfRunning()) continue;
        // Waited, but no slot is left for the retry within the call: the portal's own answer stands.
        return withAttempts(err, attempt);
      }
      return withAttempts(tooLongToWait(err), attempt);
    }

    // 500 / a non-JSON 5xx / a 408 from a server in front of the portal: one retry for reads and
    // version-guarded writes. Any other non-JSON 4xx is a refusal (classifyFailure): a retry would
    // be refused again, and a write sent twice is then read back and reported as uncertain
    // although nothing was saved.
    const infra =
      err.code === 'internal_error' || err.code === 'timeout' || (err.code === 'non_json' && raw.status >= 500);
    if (
      infra &&
      retryableOnFailure(req.method) &&
      attempt < HTTP_CONFIG.RETRY.MAX_AUTOMATIC_RETRIES &&
      roomFor(HTTP_CONFIG.RETRY.BACKOFF_MS)
    ) {
      await sleep(HTTP_CONFIG.RETRY.BACKOFF_MS);
      if (await slotIfRunning()) {
        attempt++;
        continue;
      }
    }
    return withAttempts(err, attempt);
  }
}

/** The error, saying how many times the request was sent when it was retried (`attempts`). */
function withAttempts(err: ErrorResponse, retries: number): ErrorResponse {
  return retries > 0 ? { ...err, attempts: retries + 1 } : err;
}
