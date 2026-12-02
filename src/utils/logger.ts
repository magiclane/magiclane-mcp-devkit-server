/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Logger utility for the MCP server.
 *
 * All output goes to stderr to keep stdout clean for JSON-RPC protocol communication.
 * Includes timestamp formatting for all log levels: info, error, warn, and debug.
 *
 * Info and debug logs are gated behind the `VERBOSE` environment variable and only
 * printed when it is enabled ("true"/"1"/"yes"/"on", case-insensitive). Warnings and
 * errors are always printed: a warning is what the operator has to see without having
 * asked for it (the server listening beyond this computer, a caller with a wrong key,
 * a create whose outcome is unknown), so it must not depend on a debugging switch.
 *
 * Text that comes from outside the server (a name, a header, a path, a tool argument) goes into
 * a line through {@link loggedName} or {@link loggedText}: cut short, quoted, and in printable
 * ASCII, so that no character in it can act on the terminal that shows the log.
 */

const getTimestamp = (): string => new Date().toISOString();

/**
 * Whether verbose (non-error) logging is enabled.
 *
 * Read from `process.env.VERBOSE` on each call so the flag can be toggled at
 * runtime (e.g. in tests) without needing to reimport the module. Defaults to
 * false when unset or set to any value other than "true"/"1"/"yes"/"on".
 */
const isVerbose = (): boolean => /^(true|1|yes|on)$/i.test(process.env.VERBOSE ?? '');

/** The server's log, written to stderr; stdout carries the MCP protocol. */
export const logger = {
  /**
   * Logs an informational message to stderr (only when `VERBOSE` is enabled).
   *
   * Use for general operational messages, successful operations, and status updates.
   *
   * @param {string} msg - The informational message to log
   */
  info: (msg: string): void => {
    if (isVerbose()) console.error(`[${getTimestamp()}] [INFO]: ${msg}`);
  },

  /**
   * Logs an error message to stderr. Always printed, regardless of `VERBOSE`.
   *
   * Use for error conditions, exceptions, and failure scenarios that require attention.
   *
   * @param {string} msg - The error message to log
   */
  error: (msg: string): void => {
    console.error(`[${getTimestamp()}] [ERROR]: ${msg}`);
  },

  /**
   * Logs a warning message to stderr. Always printed, regardless of `VERBOSE`.
   *
   * Use for what does not stop the server but the operator should know: a risky
   * setting, a refused caller, a fallback. A line may be written for every request
   * of a caller without the key, so keep what it takes from the request short.
   *
   * @param {string} msg - The warning message to log
   */
  warn: (msg: string): void => {
    console.error(`[${getTimestamp()}] [WARN]: ${msg}`);
  },

  /**
   * Logs a debug message to stderr (only when `VERBOSE` is enabled).
   *
   * Use for detailed diagnostic information helpful during development
   * and troubleshooting.
   *
   * @param {string} msg - The debug message to log
   */
  debug: (msg: string): void => {
    if (isVerbose()) console.error(`[${getTimestamp()}] [DEBUG]: ${msg}`);
  },
};

/** Longest name (a method, a tool, an origin, a path, a User-Agent, a name a tool was given) shown in a log line. */
export const MAX_LOGGED_NAME = 60;

/**
 * A string or a short list as JSON, with every character outside printable ASCII written as its
 * `\u` escape. JSON quoting alone leaves the C1 control characters (U+0080 to U+009F), the line
 * and paragraph separators and the characters that change a line's direction as they are, and a
 * terminal that shows the log acts on them. Letters outside ASCII are escaped too: one rule, with
 * no character to forget.
 *
 * @param value - A string, or a list of strings, numbers and booleans
 * @returns Its JSON text, in printable ASCII only
 */
export function asciiJson(value: string | readonly unknown[]): string {
  return JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * A text from outside the server, for a log line: quoted and in printable ASCII
 * ({@link asciiJson}). A text longer than `max` characters is cut to them, and `cutMark` is
 * written after the escaped part, inside the quotes, so the mark is never escaped itself.
 *
 * @param text - The text
 * @param max - The most characters of it to show
 * @param cutMark - What follows a text that was cut short, such as `...`: printable ASCII, like the rest
 */
export function loggedText(text: string, max: number, cutMark: string): string {
  if (text.length <= max) return asciiJson(text);
  return `${asciiJson(text.slice(0, max)).slice(0, -1)}${cutMark}"`;
}

/**
 * A method name, tool name, origin, path, User-Agent or the name a tool was given, for a log
 * line: cut to {@link MAX_LOGGED_NAME} characters, quoted, and in printable ASCII
 * ({@link loggedText}). Anything but a string is named by its type.
 *
 * @param value - What a request or a tool call carried
 */
export function loggedName(value: unknown): string {
  if (typeof value !== 'string') return `(${typeof value})`;
  return loggedText(value, MAX_LOGGED_NAME, '...');
}
