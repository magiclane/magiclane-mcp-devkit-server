/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The secrets the server takes from its environment: the portal secret key, and the Offline
 * Maps API token and its secret. Each is sent in an `Authorization` header and nowhere else.
 */
export const SECRET_ENV = [
  'MAGICLANE_SECRET_KEY',
  'MAGICLANE_OFFLINE_MAPS_API_KEY',
  'MAGICLANE_OFFLINE_MAPS_SECRET',
  'MCP_AUTH_TOKEN',
] as const;

/**
 * Why a secret from the environment cannot be used as it is, or undefined when it can.
 *
 * A secret goes into a request header, so it must be visible ASCII characters only. A value
 * with a line break, a space or another character in it (a key pasted over two lines, for
 * example) is refused by the HTTP client with a message that quotes the whole header. Checked
 * at startup, such a value never reaches a request. The sentence names the variable and the
 * place of the character, never the value.
 *
 * @param name - The environment variable
 * @param value - Its value, not empty
 * @returns A sentence for the person who configures the server, or undefined
 */
export function secretProblem(name: string, value: string): string | undefined {
  const at = value.search(/[^\x21-\x7e]/);
  if (at === -1) return undefined;
  const what = /\s/.test(value[at])
    ? 'a space or a line break'
    : 'a control character or a character outside plain ASCII';
  return (
    `${name} has ${what} in it (character ${at + 1} of ${value.length}). It is sent in a request header, so it ` +
    'must be one run of plain visible characters: set it again, without spaces or line breaks.'
  );
}

/**
 * A text with the server's secrets masked, for a log line.
 *
 * Masks every configured secret wherever it stands, and whatever follows `Bearer ` up to the
 * next double quote: the HTTP client quotes a header value it refuses, and that value may hold
 * a secret that is not in the environment (tests pass their own) or not in the form it was set.
 *
 * @param text - The text to log, such as the message of a caught error
 * @param env - Where the secrets are; a parameter so tests need not change the real one
 */
export function redactSecrets(text: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  let masked = text.replace(/Bearer [^"]*/g, 'Bearer ***');
  for (const name of SECRET_ENV) {
    const value = env[name];
    if (value) masked = masked.split(value).join('***');
  }
  return masked;
}
