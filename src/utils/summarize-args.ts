/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { asciiJson, loggedText } from './logger.js';

/** Longest rendering of one string argument in a log line. */
const MAX_STRING = 60;

/** Most arguments shown in one log line; the rest are counted. */
const MAX_ARGS = 20;

/** Longest list shown item by item: more items than this cannot fit in MAX_STRING characters. */
const MAX_INLINE_ITEMS = MAX_STRING / 2;

/** An argument name that is shown as it is. Any other name is quoted and cut short like a value. */
const PLAIN_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * Tool arguments whose value is a secret: a log line shows them as `"***"`, whatever they
 * hold. The secret key is not among them, because no tool takes it (it comes from the
 * environment). A new tool input that is a secret must be added here; a test checks every
 * input the tools describe as write-only.
 */
export const SECRET_ARGS: ReadonlySet<string> = new Set(['offlineMapsKey']);

/**
 * Renders tool arguments as one short log-friendly line.
 *
 * Scalars are shown as they are (strings truncated), arrays by their length and
 * objects by their key count, so a 190 KB style document becomes `data={3 keys}`
 * instead of flooding the log. The arguments in {@link SECRET_ARGS} are masked. Strings,
 * odd names and lists are written in printable ASCII ({@link asciiJson}): a C1 control
 * character, a line separator or a character that turns a line's direction is written as its
 * `\u` escape, so that a caller cannot act on the terminal that shows the log.
 *
 * The arguments come from a caller, and the line is built for every call, so this must
 * hold for anything JSON can carry: it never looks inside a nested value, shows at most
 * MAX_ARGS arguments, and quotes a name that is not a plain identifier, so that neither a
 * deeply nested argument nor an odd name can break the caller or the log.
 *
 * @example summarizeArgs({ id: '2b99', includeData: false }) // 'id="2b99" includeData=false'
 */
export function summarizeArgs(args: unknown): string {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return describe(args);
  const record = args as Record<string, unknown>;
  const names = Object.keys(record).filter((name) => record[name] !== undefined);
  const parts = names
    .slice(0, MAX_ARGS)
    .map((name) => `${label(name)}=${SECRET_ARGS.has(name) ? '"***"' : describe(record[name])}`);
  if (names.length > MAX_ARGS) parts.push(`...(${names.length - MAX_ARGS} more)`);
  return parts.length > 0 ? parts.join(' ') : '(no arguments)';
}

/** An argument name for the log line: as it is when it is a plain identifier, otherwise quoted like a value. */
function label(name: string): string {
  return PLAIN_NAME.test(name) ? name : describe(name);
}

/** Whether a value can be an item of a list that is written out: a short string, a number or a boolean. */
function isShortScalar(v: unknown): boolean {
  return typeof v === 'string' ? v.length <= MAX_STRING : typeof v === 'number' || typeof v === 'boolean';
}

/**
 * One argument value, or an odd name, for the log line. A string is quoted, escaped and cut to
 * MAX_STRING characters, with its length said after the cut; a short list of short scalars is
 * written out; any other list, and any object, is described by its size.
 */
function describe(v: unknown): string {
  // The length goes after the escaped part, so it is never escaped itself; the mark is ASCII too.
  if (typeof v === 'string') return loggedText(v, MAX_STRING, `...(${v.length} chars)`);
  if (Array.isArray(v)) {
    // Only a short list of short scalars is written out. Any other array is described by its
    // length without being serialized: an array nested a few thousand deep overflows the stack.
    // The length that counts is that of the escaped text, where one character can take six.
    const short = v.length <= MAX_INLINE_ITEMS && v.every(isShortScalar);
    const inline = short ? asciiJson(v) : '';
    return short && inline.length <= MAX_STRING ? inline : `[${v.length} items]`;
  }
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).length} keys}`;
  return String(v);
}
