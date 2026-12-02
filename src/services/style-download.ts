/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { DOWNLOAD_DEFAULTS, STYLES_API } from '../config/constants.js';
import type { DownloadStyleParameters } from '../schemas/styles/download-style-parameters.js';
import type { ErrorResponse } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import { createErrorResponse, portalBinary, wrapError } from '../utils/requests.js';
import type { RequestDeps } from '../utils/requests.js';
import { errorMessage } from '../utils/errors.js';
import { resolveWritePath, styleDownloadPathProblem, writeLocalFile } from '../utils/local-paths.js';

/** Result of `download_style`. */
export interface DownloadResult {
  id: string;
  format: 'json' | 'proto';
  bytes: number;
  contentType: string;
  /** Filename the portal suggested (Content-Disposition). */
  filename?: string;
  /** Absolute path written, when a path was given. */
  path?: string;
  /** The style JSON, when format=json and no path was given. */
  data?: Record<string, unknown>;
  /** The binary, base64-encoded, when format=proto, no path, and small enough. */
  base64?: string;
  note: string;
}

/** How the server that calls {@link downloadStyle} can deliver the bytes. */
export interface DownloadOptions {
  /**
   * True (the default) on the local server, which can write the download to `path`. False over
   * HTTP: a path would name a file on the server, so the download is only returned inline.
   */
  localFiles?: boolean;
}

/**
 * Downloads a style as JSON or as the .style file the SDK loads (GET /styles/{id}/download).
 *
 * With `path` (local server only) the bytes are written to disk; without it JSON is returned
 * inline and a binary only below DOWNLOAD_DEFAULTS.INLINE_PROTO_MAX_BYTES (base64), so binary
 * content never floods the model's context. A path that is refused (a network path, a file
 * that exists while `overwrite` is not set) is refused before the portal is asked.
 */
export async function downloadStyle(
  params: DownloadStyleParameters,
  deps: RequestDeps = {},
  { localFiles = true }: DownloadOptions = {}
): Promise<DownloadResult | ErrorResponse> {
  // The HTTP schema has no path; checking here as well keeps a stray one off the server's disk.
  const target = localFiles && params.path ? await resolveWritePath(params.path, params.overwrite) : undefined;
  if (isErrorResponse(target)) return target;
  // Before the portal is asked: a style is not written where another program would act on it.
  const unfit = target ? styleDownloadPathProblem(target.abs) : undefined;
  if (unfit) return createErrorResponse(unfit, 400, { code: 'validation' });

  const res = await portalBinary(
    {
      method: 'GET',
      path: STYLES_API.ROUTES.DOWNLOAD(params.id),
      query: { format: params.format === 'proto' ? 'proto' : undefined },
    },
    deps
  );
  if (isErrorResponse(res)) return wrapError('Could not download the style', res);

  const base: DownloadResult = {
    id: params.id,
    format: params.format,
    bytes: res.bytes.byteLength,
    contentType: res.contentType,
    filename: res.filename,
    note:
      'Built from the last saved content of the style, whether or not it was published in Studio; this is what an ' +
      'app loads when given the style.',
  };

  if (target) {
    let leftover: string | undefined;
    try {
      leftover = await writeLocalFile(target, res.bytes);
    } catch (err) {
      return createErrorResponse(
        `Downloaded ${res.bytes.byteLength} bytes but could not write ${target.abs}: ${errorMessage(err)}`,
        500
      );
    }
    if (!leftover) return { ...base, path: target.abs };
    return {
      ...base,
      path: target.abs,
      note: `${base.note} A temporary file beside it, ${leftover}, could not be removed and can be deleted.`,
    };
  }

  if (params.format === 'json') {
    const text = new TextDecoder().decode(res.bytes);
    try {
      return { ...base, data: JSON.parse(text) as Record<string, unknown> };
    } catch {
      return createErrorResponse('The portal returned a JSON download that could not be parsed', 502, {
        code: 'non_json',
      });
    }
  }

  if (res.bytes.byteLength > DOWNLOAD_DEFAULTS.INLINE_PROTO_MAX_BYTES) {
    return createErrorResponse(
      `The .style file is ${res.bytes.byteLength} bytes, too large to return inline` +
        (localFiles
          ? '; call download_style again with a path to write it to a file.'
          : ` (limit ${DOWNLOAD_DEFAULTS.INLINE_PROTO_MAX_BYTES} bytes). This server cannot write files on your ` +
            'computer; download it with the local (stdio) server, which takes a path.'),
      413,
      { code: 'validation' }
    );
  }
  return {
    ...base,
    base64: Buffer.from(res.bytes).toString('base64'),
    note:
      base.note +
      (localFiles
        ? ' Returned base64-encoded because no path was given; pass a path to write it to disk instead.'
        : ' Returned base64-encoded.'),
  };
}
