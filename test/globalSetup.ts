/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import 'dotenv/config';
import { parse } from 'dotenv';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEY_HELP_URL, STYLES_API } from '../src/config/constants.js';
import { namesToolsets, parseToolsets } from '../src/config/toolsets.js';
import type { Toolset } from '../src/config/toolsets.js';

type Env = Record<string, string | undefined>;

/** A key the tests can use: set, and not the placeholder of .env.example. */
const usable = (value: string | undefined): boolean => Boolean(value?.trim()) && !value!.includes('YOUR_');

/**
 * Returns true when a usable (non-placeholder) Magic Lane secret key is configured.
 * Live integration tests use this to skip themselves when no key is available.
 */
export function hasLiveSecretKey(env: Env = process.env): boolean {
  const key = env.MAGICLANE_SECRET_KEY;
  return usable(key) && key!.startsWith('mlsk_');
}

/**
 * Returns true when the offline maps live tests can run: an application's API token
 * (MAGICLANE_OFFLINE_MAPS_API_KEY) and its secret (MAGICLANE_OFFLINE_MAPS_SECRET), neither a placeholder. The portal
 * secret key plays no part in the Offline Maps API.
 */
export function hasLiveOfflineMapsKeys(env: Env = process.env): boolean {
  return usable(env.MAGICLANE_OFFLINE_MAPS_API_KEY) && usable(env.MAGICLANE_OFFLINE_MAPS_SECRET);
}

/**
 * Returns true when MAGICLANE_TOOLSETS offers the given toolset: unset, empty, only commas and
 * spaces, or "all" offer every one. The live tests of a toolset run only when it is offered, so a
 * run limited to one toolset (MAGICLANE_TOOLSETS=offline_maps) makes no real call for the others.
 */
export function toolsetChosen(toolset: Toolset, env: Env = process.env): boolean {
  try {
    return parseToolsets(env.MAGICLANE_TOOLSETS).includes(toolset);
  } catch {
    // An unknown toolset name: liveKeyReport says so, and no live test runs.
    return false;
  }
}

/**
 * Whether MAGICLANE_TOOLSETS names offline_maps itself, rather than offering it through "all" or
 * by default: read as the server reads it (namesToolsets).
 */
function offlineMapsNamed(env: Env): boolean {
  return toolsetChosen('offline_maps', env) && namesToolsets(env.MAGICLANE_TOOLSETS);
}

/**
 * Whether the Offline Maps API live tests run:
 *
 * - MAGICLANE_TOOLSETS names offline_maps (or an alias of it): yes. Without the token and the
 *   secret they then fail, as the server itself refuses to start in that configuration.
 * - MAGICLANE_TOOLSETS is unset, empty, only commas and spaces, or "all": only when both keys are
 *   set; otherwise they are skipped with a warning, as the server leaves the offline maps tools
 *   out of the default.
 * - Any other list: no.
 */
export function offlineMapsLiveTestsEnabled(env: Env = process.env): boolean {
  if (!toolsetChosen('offline_maps', env)) return false;
  return offlineMapsNamed(env) || hasLiveOfflineMapsKeys(env);
}

/** One message of {@link liveKeyReport}. */
export interface LiveKeyMessage {
  level: 'error' | 'warning';
  text: string;
}

/** `A`, `A and B`, `A, B and C`. */
const listOf = (names: string[]): string => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** The boxed heading of a message, as wide as its title. */
function banner(title: string, body: string[]): string {
  const rule = '='.repeat(title.length + 4);
  return [rule, `  ${title}`, rule, '', ...body].join('\n');
}

/**
 * What is wrong with the named keys, none of them usable: those that are not set, and those that
 * still hold the placeholder of .env.example.
 */
function missing(names: string[], env: Env, label: 'ERROR' | 'WARNING'): string {
  const unset = names.filter((name) => !env[name]?.trim());
  const kept = names.filter((name) => env[name]?.trim());
  const parts = [
    ...(unset.length > 0 ? [`${listOf(unset)} ${unset.length === 1 ? 'is' : 'are'} not set`] : []),
    ...(kept.length > 0
      ? [
          `${listOf(kept)} still ${kept.length === 1 ? 'holds the placeholder' : 'hold the placeholders'} from .env.example`,
        ]
      : []),
  ];
  return `${label}: ${parts.join(', and ')}`;
}

/**
 * The lines telling how to set the keys and how to run the tests with them. With a .env file
 * (`envFile`), the keys go in it; without one, it is made from .env.example first.
 */
function howToSet(names: string[], what: string, envFile: Env | undefined, toolsets?: string): string[] {
  const values = names.map((name) => `${name}=${name === 'MAGICLANE_SECRET_KEY' ? 'mlsk_your_key' : 'your_value'}`);
  return [
    ...(envFile === undefined
      ? [
          `Copy .env.example to .env and set ${what}:`,
          '  cp .env.example .env',
          `  # Edit .env with your actual ${names.length === 1 ? 'key' : 'keys'}`,
        ]
      : [`Set ${what} in .env.`]),
    '',
    'Or run tests with:',
    `  ${[...values, ...(toolsets ? [`MAGICLANE_TOOLSETS=${toolsets}`] : [])].join(' ')} npm test`,
  ];
}

/**
 * The values the project's .env file sets, or undefined when there is none. dotenv never
 * overrides a variable the shell already sets, so a value can come from either.
 *
 * @param path - The file; .env in the folder the tests run in
 */
export function readEnvFile(path = '.env'): Env | undefined {
  return existsSync(path) ? parse(readFileSync(path)) : undefined;
}

/** Where a variable's value comes from, for a message: .env, or the shell, which wins over .env. */
function origin(name: string, env: Env, envFile: Env | undefined): string {
  const inFile = envFile?.[name];
  if (inFile !== undefined && inFile === env[name]) return 'in .env';
  return inFile === undefined ? "in your shell's environment" : "in your shell's environment (which wins over .env)";
}

/** Whether a value has the shape of a JWT (three base64url parts, a JSON header first): an API key. */
const looksLikeJwt = (value: string): boolean => /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(value);

/**
 * The message about MAGICLANE_SECRET_KEY when the style or project tools are chosen, or undefined
 * when the key has the form of a secret key. Neither the value nor its length is shown, only
 * where it was set.
 */
function secretKeyMessage(env: Env, envFile: Env | undefined, portal: string[]): LiveKeyMessage | undefined {
  const key = env.MAGICLANE_SECRET_KEY;
  const { KEY_PREFIX: prefix, KEY_LENGTH: length } = STYLES_API;
  const skipped = `The live ${listOf(portal)} tests were skipped.`;
  if (!key?.trim()) {
    return {
      level: 'error',
      text: banner('ERROR: MAGICLANE_SECRET_KEY is not set', [
        ...howToSet(['MAGICLANE_SECRET_KEY'], `your secret key (${prefix}...)`, envFile),
        '',
        skipped,
      ]),
    };
  }
  if (!usable(key)) {
    return {
      level: 'error',
      text: banner(missing(['MAGICLANE_SECRET_KEY'], env, 'ERROR'), [
        `Replace it ${origin('MAGICLANE_SECRET_KEY', env, envFile)} with your secret key (${prefix}...), created under CLI & Access at ${KEY_HELP_URL}.`,
        '',
        skipped,
      ]),
    };
  }
  if (!key.startsWith(prefix)) {
    return {
      level: 'error',
      text: banner('ERROR: MAGICLANE_SECRET_KEY is set, but not to a secret key', [
        `The value set ${origin('MAGICLANE_SECRET_KEY', env, envFile)} is not a Magic Lane secret key, which starts with ${prefix}.`,
        ...(looksLikeJwt(key.trim())
          ? ['It looks like an API key, which apps use with the SDKs; the tools need a secret key.']
          : []),
        `Create a secret key under CLI & Access at ${KEY_HELP_URL}, and set it in place of this value.`,
        '',
        skipped,
      ]),
    };
  }
  if (key.length !== length) {
    return {
      level: 'warning',
      text: banner('WARNING: MAGICLANE_SECRET_KEY does not look complete', [
        `The key set ${origin('MAGICLANE_SECRET_KEY', env, envFile)} starts with ${prefix}, but is not as long as a secret key.`,
        `If it was cut short when it was pasted, the live ${listOf(portal)} tests fail with key_invalid.`,
      ]),
    };
  }
  return undefined;
}

/**
 * What the live tests are missing for the chosen MAGICLANE_TOOLSETS, as messages to print before
 * the run; empty when every live test of the chosen toolsets can run.
 *
 * - styles or projects chosen, and MAGICLANE_SECRET_KEY not set, still the placeholder, or set to
 *   something else than a secret key (an API key, say): an error that says which; their live
 *   tests are skipped. A key with the prefix but not the length of a secret key: a warning that
 *   it may be incomplete.
 * - offline_maps named, a key of it missing: an error naming only those keys; its live tests fail.
 * - "all" or unset, an offline maps key missing: a warning; the offline maps live tests are skipped.
 * - an unknown toolset name: an error; no live test runs.
 */
export function liveKeyReport(
  env: Env = process.env,
  envFile: Env | undefined = env === process.env ? readEnvFile() : undefined
): LiveKeyMessage[] {
  try {
    parseToolsets(env.MAGICLANE_TOOLSETS);
  } catch (err) {
    return [
      {
        level: 'error',
        text: banner('ERROR: MAGICLANE_TOOLSETS is not valid', [
          err instanceof Error ? err.message : String(err),
          '',
          'No live test runs. Use styles, projects, offline_maps or all (comma-separated).',
        ]),
      },
    ];
  }

  const messages: LiveKeyMessage[] = [];
  const portal = (['styles', 'projects'] as const).filter((t) => toolsetChosen(t, env));
  const secret = portal.length > 0 ? secretKeyMessage(env, envFile, portal) : undefined;
  if (secret) messages.push(secret);

  if (toolsetChosen('offline_maps', env) && !hasLiveOfflineMapsKeys(env)) {
    const keys = (['MAGICLANE_OFFLINE_MAPS_API_KEY', 'MAGICLANE_OFFLINE_MAPS_SECRET'] as const).filter(
      (k) => !usable(env[k])
    );
    const what = "your application's API token and its secret";
    messages.push(
      offlineMapsNamed(env)
        ? {
            level: 'error',
            text: banner(missing(keys, env, 'ERROR'), [
              ...howToSet(keys, what, envFile, env.MAGICLANE_TOOLSETS?.trim()),
              '',
              'The Offline Maps API live tests will FAIL: they do not skip when offline_maps is named.',
            ]),
          }
        : {
            level: 'warning',
            text: banner(missing(keys, env, 'WARNING'), [
              ...howToSet(keys, what, envFile),
              '',
              'The Offline Maps API live tests were skipped.',
            ]),
          }
    );
  }
  return messages;
}

/** Prints the messages of {@link liveKeyReport}: errors in red, warnings in yellow. */
function printLiveKeyReport(): void {
  for (const { level, text } of liveKeyReport()) {
    const color = level === 'error' ? '\x1b[31m' : '\x1b[33m';
    console.warn(`\n${color}${text}\x1b[0m\n`);
  }
}

/**
 * Gives the run one folder for everything the tests write, and returns what removes it.
 *
 * The tests make their folders with `mkdtemp(join(tmpdir(), ...))` and leave them: each holds
 * what a test wants to look at after the call. The system's temporary folder is named by an
 * environment variable (TMPDIR, or TEMP and TMP on Windows), which the test workers and the
 * servers they start inherit, so pointing it at a folder of this run puts all of them there,
 * and removing that one folder at the end leaves nothing behind.
 *
 * @param env - The environment to change; the workers start with a copy of it
 * @returns Removes the folder; a file still held open is tried again for a moment, then left
 */
export function useRunFolder(env: Env = process.env): () => void {
  const root = mkdtempSync(join(tmpdir(), 'devkit-tests-'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) env[name] = root;
  return () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export default function setup(): () => void {
  const removeRunFolder = useRunFolder();
  // Unit tests run fully offline against fake APIs, so a missing key never aborts the run: it
  // decides which live tests run (see liveKeyReport). The messages saying so are printed by the
  // teardown this returns, which vitest runs after the summary and the coverage report, so they
  // are the last thing on the screen rather than scrolled away above the results.
  return () => {
    removeRunFolder();
    printLiveKeyReport();
  };
}
