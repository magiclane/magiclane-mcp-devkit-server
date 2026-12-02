/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { asciiJson } from '../utils/logger.js';
import { STYLES_API } from './constants.js';
import { secretProblem } from './secrets.js';

/**
 * Toolsets: the groups of tools a server offers, chosen with MAGICLANE_TOOLSETS.
 *
 * Every tool's name, description and input schema is sent to the model in every
 * conversation, so a user who only edits styles should not pay for the project tools.
 * A toolset that is off is also off for safety: its tools are not registered at all,
 * whatever the secret key's levels allow.
 *
 * - `styles`   Magic Lane Studio styles, templates, validation and the style reference
 *              (and the MCP resources they refer to)
 * - `projects` developer portal projects and their API keys
 * - `offline_maps` the Offline Maps API: map versions, the catalog and map file downloads. Also
 *              needs MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET; without them the toolset
 *              is left out (see config/env.ts)
 */
export const TOOLSETS = ['styles', 'projects', 'offline_maps'] as const;

/** One toolset name. */
export type Toolset = (typeof TOOLSETS)[number];

/** Every toolset, in canonical order: the default. */
export const ALL_TOOLSETS: readonly Toolset[] = TOOLSETS;

/** Accepted spellings besides the canonical names. */
const ALIASES: Readonly<Record<string, Toolset>> = {
  style: 'styles',
  studio: 'styles',
  project: 'projects',
  'api-keys': 'projects',
  api_keys: 'projects',
  keys: 'projects',
  'offline-maps': 'offline_maps',
  offlinemaps: 'offline_maps',
  offline: 'offline_maps',
};

/** The variables the `offline_maps` toolset needs besides being chosen: the API token and its secret. */
export const OFFLINE_MAPS_ENV = ['MAGICLANE_OFFLINE_MAPS_API_KEY', 'MAGICLANE_OFFLINE_MAPS_SECRET'] as const;

/**
 * The toolsets the server actually offers: the chosen ones, without `offline_maps` when its two
 * credentials are not set. Setting only one of the two, or naming `offline_maps` explicitly
 * without them, is a configuration mistake and stops the server; the default ("all") simply
 * leaves the toolset out.
 *
 * A credential that is set must also be fit for a request header (`secretProblem`): one with a
 * space or a line break in it stops the server, whichever toolsets are chosen.
 *
 * @param chosen - parseToolsets(MAGICLANE_TOOLSETS)
 * @param raw - The raw MAGICLANE_TOOLSETS value, to tell "all" from an explicit list
 * @param env - The environment (process.env)
 * @throws {Error} On a half-configured or explicitly requested but not configured toolset, or a
 *   credential that cannot be sent in a header
 */
export function effectiveToolsets(
  chosen: readonly Toolset[],
  raw: string | undefined,
  env: Readonly<Record<string, string | undefined>>
): Toolset[] {
  const set = OFFLINE_MAPS_ENV.filter((name) => (env[name] ?? '').trim() !== '');
  for (const name of set) {
    const problem = secretProblem(name, env[name] as string);
    if (problem) throw new Error(problem);
  }
  if (set.length === 1) {
    const missing = OFFLINE_MAPS_ENV.find((name) => !set.includes(name));
    throw new Error(
      `${set[0]} is set but ${missing} is not: the Offline Maps API needs both the application's API token ` +
        '(MAGICLANE_OFFLINE_MAPS_API_KEY) and its secret (MAGICLANE_OFFLINE_MAPS_SECRET). Set both, or neither to leave the offline ' +
        'maps tools out.'
    );
  }
  if (set.length === 2 || !chosen.includes('offline_maps')) return [...chosen];
  if (namesToolsets(raw)) {
    throw new Error(
      `MAGICLANE_TOOLSETS includes "offline_maps", but ${OFFLINE_MAPS_ENV.join(' and ')} are not set. Set the ` +
        "application's API token and its secret, or remove offline_maps from MAGICLANE_TOOLSETS."
    );
  }
  return chosen.filter((t) => t !== 'offline_maps');
}

/**
 * The names in a MAGICLANE_TOOLSETS value: split at commas and spaces, lower-cased, empty ones
 * dropped. The one reading of the value, so that {@link parseToolsets} and {@link namesToolsets}
 * (and through them config/env.ts) always see the same names: a value of commas and spaces only
 * names nothing, and means the default for both.
 *
 * @param raw - The raw environment value
 */
function toolsetNames(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .map((name) => name.toLowerCase())
    .filter((name) => name.length > 0);
}

/**
 * Whether a MAGICLANE_TOOLSETS value names its toolsets itself, rather than taking the default
 * (unset, empty, only commas and spaces, or with "all" in it). A toolset that was named must
 * work, so a missing credential for it stops the server; one offered only by default is left
 * out instead.
 *
 * @param raw - The raw environment value
 */
export function namesToolsets(raw: string | undefined): boolean {
  const names = toolsetNames(raw);
  return names.length > 0 && !names.includes('all');
}

/** A name short and plain enough that a person could have meant it as a toolset name: letters of any script, digits, _ . - */
const QUOTABLE_NAME = /^[\p{L}\p{N}_.-]{1,24}$/u;

/** The words a MAGICLANE_TOOLSETS value may hold. */
const KNOWN_NAMES: ReadonlySet<string> = new Set([...ALL_TOOLSETS, 'all']);

/**
 * Whether a name is toolset names joined or wrapped by other characters, such as
 * `styles;projects`, `styles/offline_maps` or `"styles"`: a list written with the wrong
 * separator. It holds nothing but known names and other characters, so it can be quoted.
 */
function wronglyJoined(name: string): boolean {
  const words = name.split(/[^a-z0-9_]+/).filter((word) => word.length > 0);
  return words.length > 0 && words.every((word) => KNOWN_NAMES.has(word));
}

/**
 * Whether an unknown name may be quoted in the startup error, which goes to the client's log:
 * only one that could be a mistyped toolset name, or toolset names joined by something other than
 * a comma. Anything else may be a key pasted into the wrong setting (the extension shows the
 * toolsets next to the keys), and only its length is given.
 */
function quotable(name: string): boolean {
  return (QUOTABLE_NAME.test(name) || wronglyJoined(name)) && !name.startsWith(STYLES_API.KEY_PREFIX);
}

/**
 * The unknown names of a MAGICLANE_TOOLSETS value, for the startup error: the names that could
 * be toolset names quoted, the others by their length only, and then a hint when a name starts
 * like a secret key.
 *
 * @param unknown - The unknown names, as read (lower-cased)
 */
function unknownNamesText(unknown: readonly string[]): string {
  // Quoted in printable ASCII: a letter outside it, or a control character, as its escape.
  const quoted = unknown.filter(quotable).map((name) => asciiJson(name));
  const lengths = unknown.filter((name) => !quotable(name)).map((name) => String(name.length));
  const parts: string[] = [];
  if (quoted.length > 0) parts.push(`unknown toolset${quoted.length > 1 ? 's' : ''} ${quoted.join(', ')}`);
  if (lengths.length === 1) {
    parts.push(`an unknown name of ${lengths[0]} character${lengths[0] === '1' ? '' : 's'} (not shown)`);
  }
  if (lengths.length > 1) {
    const listed = `${lengths.slice(0, -1).join(', ')} and ${lengths[lengths.length - 1]}`;
    parts.push(`${lengths.length} unknown names of ${listed} characters (not shown)`);
  }
  const prefix = STYLES_API.KEY_PREFIX;
  const keys = unknown.filter((name) => name.startsWith(prefix)).length;
  const hint =
    keys === 0
      ? ''
      : keys === 1
        ? ` The name that starts with "${prefix}" looks like a secret key, which belongs in MAGICLANE_SECRET_KEY.`
        : ` The names that start with "${prefix}" look like secret keys; a secret key belongs in MAGICLANE_SECRET_KEY.`;
  return `${parts.join(' and ')}.${hint}`;
}

/**
 * Parses the MAGICLANE_TOOLSETS value: names separated by commas or spaces, case-insensitive.
 * Empty, unset, only commas and spaces, or `all` means every toolset. The result is
 * deduplicated and in canonical order.
 *
 * @param value - The raw environment value
 * @returns The enabled toolsets (never empty)
 * @throws {Error} When a name is unknown, listing the valid names. A name that could not be a
 *   toolset name is not quoted, only its length is given: it may be a secret pasted here.
 */
export function parseToolsets(value: string | undefined): Toolset[] {
  const names = toolsetNames(value);
  if (names.length === 0 || names.includes('all')) return [...ALL_TOOLSETS];

  const chosen = new Set<Toolset>();
  const unknown: string[] = [];
  for (const name of names) {
    // Object.hasOwn: "constructor" or "__proto__" must not find something inherited.
    const toolset = (TOOLSETS as readonly string[]).includes(name)
      ? (name as Toolset)
      : Object.hasOwn(ALIASES, name)
        ? ALIASES[name]
        : undefined;
    if (toolset) chosen.add(toolset);
    else unknown.push(name);
  }
  if (unknown.length > 0) {
    throw new Error(
      `MAGICLANE_TOOLSETS has ${unknownNamesText(unknown)} ` +
        `Use a comma-separated list of ${TOOLSETS.map((t) => `"${t}"`).join(', ')}, or "all" (the default).`
    );
  }
  return TOOLSETS.filter((t) => chosen.has(t));
}
