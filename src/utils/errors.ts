/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The message of a caught value: an Error's `message`, or the value itself as text, since
 * JavaScript code can throw anything (a string, an object, undefined).
 *
 * @param err - The caught value
 * @returns A message for a log line or an error sentence
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A name or code that is a plain identifier, so it cannot carry anything from a request. */
const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/**
 * What may be said about a caught value where its message may not: the kind of error and the
 * system's code for the failure when there is one, such as "TypeError, ECONNRESET".
 *
 * The message of an error thrown while a request is sent can quote that request, its
 * `Authorization` header included, so it must not go into an answer. The error's name and its
 * code (its own, or its cause's, which is where `fetch` puts a connection failure) are fixed
 * words, and each is used only when it looks like one.
 *
 * @param err - The caught value
 * @returns The words to put in an error sentence; never the message
 */
export function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return 'a thrown value';
  const own = (err as { code?: unknown }).code;
  const inner = (err.cause as { code?: unknown } | null | undefined)?.code;
  const words = [err.name, own, inner].filter((w): w is string => typeof w === 'string' && PLAIN_WORD.test(w));
  return words.length > 0 ? [...new Set(words)].join(', ') : 'Error';
}
