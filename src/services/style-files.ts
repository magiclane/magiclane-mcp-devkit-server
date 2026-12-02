/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { constants, open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { STYLE_LIMITS } from '../config/constants.js';
import { StyleDocumentSchema } from '../schemas/styles/style-parameters.js';
import type { StyleDocumentInput } from '../schemas/styles/style-parameters.js';
import type { ErrorResponse } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import { createErrorResponse } from '../utils/requests.js';
import { errorMessage } from '../utils/errors.js';
import { resolveLocalPath } from '../utils/local-paths.js';

/** A style JSON file read from disk: the parsed JSON object and the absolute path it came from. */
export interface StyleFile {
  doc: Record<string, unknown>;
  abs: string;
}

/** The error of a style file that could not be read. */
function unreadable(abs: string, why: string): ErrorResponse {
  return createErrorResponse(`Could not read ${abs}: ${why}`, 400, { code: 'validation' });
}

/** How much of a style file is read at a time. */
const READ_CHUNK_BYTES = 1024 * 1024;

/**
 * How a style file is opened: for reading, and without waiting. A pipe put in the file's place
 * after it was looked at would otherwise keep the open waiting for a writer; with this, it
 * opens at once and is then refused as not a file. Windows has no such flag: it is undefined
 * there, which `|` takes as 0.
 */
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK;

// cspell:ignore pagemap kallsyms
/**
 * Reads an open file until it ends or more than `limit` bytes have arrived, so a file larger
 * than the limit is told from one that fits without reading it whole. Every read asks for a
 * whole chunk, never an odd remainder: some files take reads of whole entries only
 * (/proc/self/pagemap on Linux). Each read goes into the same chunk and only what arrived is
 * copied out, as some files give a few KiB per read (/proc/kallsyms): what is held is what was
 * read, at most a chunk more than the limit, and nothing the size of the limit is set aside for
 * a small file.
 */
async function readAtMost(handle: FileHandle, limit: number): Promise<Buffer> {
  const chunk = Buffer.alloc(READ_CHUNK_BYTES);
  const parts: Buffer[] = [];
  let total = 0;
  while (total <= limit) {
    const { bytesRead } = await handle.read(chunk, 0, READ_CHUNK_BYTES, null);
    if (bytesRead === 0) break;
    parts.push(Buffer.from(chunk.subarray(0, bytesRead)));
    total += bytesRead;
  }
  return Buffer.concat(parts, total);
}

/**
 * Reads and parses a style JSON file on the machine the server runs on.
 *
 * The path must be a local one (utils/local-paths.ts) and name a regular file no larger than
 * `maxBytes`, by default what a style can be: a device or a pipe is not opened, since opening
 * one may act on a device and reading one may never end. The file is looked at first, then
 * opened once and looked at again through the open file, then read through it: what is read is
 * what was checked. At most `maxBytes` bytes are read whatever size the system reports, which
 * is 0 for some files that hold far more (/proc on Linux). A leading
 * byte-order mark (written by some Windows editors) is ignored. Only a file that starts as a
 * JSON object is parsed, and one that is broken JSON is reported by line and column: no error
 * carries any of the file's content to the model. A missing, unreadable or unusable file is a
 * `validation` error naming the absolute path, never a thrown exception.
 */
export async function readStyleFile(
  path: string,
  maxBytes: number = STYLE_LIMITS.MAX_BODY_BYTES
): Promise<StyleFile | ErrorResponse> {
  const abs = resolveLocalPath(path);
  if (isErrorResponse(abs)) return abs;

  let text: string;
  try {
    // By its path first: a device is never opened.
    const info = await stat(abs);
    if (!info.isFile()) return unreadable(abs, 'it is not a file.');
    if (info.size > maxBytes) {
      return unreadable(abs, `it has ${info.size} bytes; a style has at most ${maxBytes}.`);
    }
    const handle = await open(abs, OPEN_FLAGS);
    try {
      // Again through the open file: something else may have been put under the name meanwhile.
      if (!(await handle.stat()).isFile()) return unreadable(abs, 'it is not a file.');
      const bytes = await readAtMost(handle, maxBytes);
      if (bytes.length > maxBytes) {
        return unreadable(abs, `it has more than ${maxBytes} bytes; a style has at most ${maxBytes}.`);
      }
      text = bytes.toString('utf-8');
    } finally {
      await handle.close();
    }
  } catch (err) {
    return unreadable(abs, errorMessage(err));
  }

  const json = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!/^\s*\{/.test(json)) {
    return createErrorResponse(`${abs} does not hold a style document: it is not a JSON object.`, 400, {
      code: 'validation',
    });
  }
  try {
    return { doc: JSON.parse(json) as Record<string, unknown>, abs };
  } catch (err) {
    return createErrorResponse(`${abs} is not valid JSON${whereParsingStopped(json, err)}.`, 400, {
      code: 'validation',
    });
  }
}

/**
 * One JSON token, or in group 1 the first character that cannot start one: a bare word, a
 * single quote, a sign or a dot before a number.
 */
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[\s{}[\]:,]+|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|([\s\S])/gy;

/** The position of the first character of `json` that cannot start a JSON token, if there is one. */
function firstNonJson(json: string): number | undefined {
  for (const token of json.matchAll(JSON_TOKEN)) {
    if (token[1] !== undefined) return token.index;
  }
  return undefined;
}

/**
 * Where JSON.parse stopped, as a line and a column. Its own message is not passed on: it can
 * quote some twenty characters of the file. The parser names a position for most errors. For
 * an unexpected token it quotes the text instead, so the token is looked for here; when there
 * is none, the file ended too early and the place is its end.
 */
function whereParsingStopped(json: string, err: unknown): string {
  const at = /at position (\d+)/.exec(errorMessage(err));
  const position = at ? Number(at[1]) : (firstNonJson(json) ?? json.length);
  const before = json.slice(0, position);
  return ` at line ${before.split('\n').length}, column ${before.length - before.lastIndexOf('\n')}`;
}

/** Whether a JSON object has at least one of the sections every style has. */
export function hasStyleSection(doc: Record<string, unknown>): boolean {
  return STYLE_LIMITS.REQUIRED_SECTIONS.some((section) => section in doc);
}

/**
 * Reads a style file for a save: the same checks as an inline `data` document (an object
 * with the three required sections), reported as a `validation` error naming the file.
 */
export async function readStyleDocumentFile(
  path: string
): Promise<{ data: StyleDocumentInput; abs: string } | ErrorResponse> {
  const file = await readStyleFile(path);
  if (isErrorResponse(file)) return file;
  const parsed = StyleDocumentSchema.safeParse(file.doc);
  if (!parsed.success) {
    // The document is a JSON object, so every issue is about one of its sections.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    return createErrorResponse(`${file.abs} does not hold a style document: ${issues}.`, 400, { code: 'validation' });
  }
  return { data: parsed.data, abs: file.abs };
}
