/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PortalErrorCode } from './styles.js';

export * from './styles.js';
export * from './projects.js';
export * from './offline-maps.js';

/**
 * Error codes produced by this server itself (as opposed to the portal's own codes).
 *
 * - `network`     the portal could not be reached or the connection dropped
 * - `timeout`     the request exceeded HTTP_TIMEOUT_SECONDS, or a server in front of the portal gave up
 *                 waiting (HTTP 408)
 * - `non_json`    the answer was not the portal's (HTML error page, proxy, unhandled server error); with a 4xx
 *                 status a server in front of the portal refused the request, which is then not retried
 * - `validation`  the tool refused the input before calling the portal
 * - `config`      a configuration problem (missing key, bad base URL)
 * - `result_mismatch` the call completed but its result does not match the tool's output
 *                 schema; the result is in `details.result` (BaseTool.structuredResponse)
 * - `integrity`   a downloaded file does not match the size or checksum its catalog lists
 * - `cancelled`   the client cancelled the call (a partial download is kept for resuming)
 */
export type LocalErrorCode =
  'network' | 'timeout' | 'non_json' | 'validation' | 'config' | 'result_mismatch' | 'integrity' | 'cancelled';

/**
 * Standardized error response interface.
 *
 * Every service returns either its result or this shape, and every tool serializes
 * it as the `isError` payload. `error` is a sentence meant for the model (and the
 * user); `code` is the machine-readable reason the model should branch on; the
 * optional fields carry the portal's `details` and the hints the notes ask for
 * (`retry_after_seconds` on 429, `request_id` on 500, `current_version` on 409).
 */
export interface ErrorResponse {
  error: string;
  status_code: number;
  code?: PortalErrorCode | LocalErrorCode;
  details?: unknown;
  retry_after_seconds?: number;
  request_id?: string;
  current_version?: string;
  /**
   * How many times the request was sent, when it was sent more than once (an automatic retry
   * after a failure with no usable answer). A version-guarded save that gets a conflict on its
   * second attempt may have been saved by its first.
   */
  attempts?: number;
  /**
   * False when the request was never sent: the tool call's time was used up before it could
   * start. Nothing was changed by it, so its outcome is not in doubt.
   */
  sent?: false;
}

/**
 * Type guard to check if a response is an error response.
 *
 * @param {unknown} response - The response object to check (can be any type)
 * @returns {boolean} True if the response is a valid ErrorResponse with non-empty error string
 */
export function isErrorResponse(response: unknown): response is ErrorResponse {
  return (
    typeof response === 'object' &&
    response !== null &&
    'error' in response &&
    typeof response.error === 'string' &&
    response.error.length > 0
  );
}
