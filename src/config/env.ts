/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { STYLES_API, KEY_HELP_URL } from './constants.js';
import { secretProblem } from './secrets.js';
import { effectiveToolsets, namesToolsets, parseToolsets } from './toolsets.js';
import { FILES_DIR_ENV, filesDirProblem, statOrNothing } from '../utils/local-paths.js';
import type { Toolset } from './toolsets.js';

/** The portal levels a secret key needs, said where the user is told to create one. */
const KEY_LEVELS =
  'with the levels for the tools you use (Studio for the style tools, Projects and API keys for the project tools)';

/** What the server says when the secret key is unset or empty: where to create one, and with which levels. */
const KEY_REQUIRED =
  `MAGICLANE_SECRET_KEY is required: create a secret key under CLI & Access at ${KEY_HELP_URL}, ${KEY_LEVELS}. ` +
  'Only the offline maps tools work without it: for those alone, set MAGICLANE_OFFLINE_MAPS_API_KEY and ' +
  'MAGICLANE_OFFLINE_MAPS_SECRET, and MAGICLANE_TOOLSETS=offline_maps.';

/** The toolsets that talk to the developer portal, and so need the secret key. */
const PORTAL_TOOLSETS: readonly Toolset[] = ['styles', 'projects'];

/**
 * A setting the server cannot start with. Its message says what to change, so it carries no
 * stack trace: an uncaught one prints that message, not the place in the code that found it.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
    this.stack = `${this.name}: ${message}`;
  }
}

/**
 * Checks the shape of the secret key at startup.
 *
 * A Magic Lane secret key starts with `mlsk_` and has a fixed length (`STYLES_API.KEY_LENGTH`), which
 * the messages do not name. Catching a pasted
 * wrong key here saves the round-trips to the portal, which counts requests with a
 * missing, invalid or revoked key: past its limit it answers
 * them with `429 too_many_failed_attempts` instead of `401 key_invalid`. A valid key is
 * never refused by that limit.
 *
 * A key with a space, a line break or another character that cannot go in a request header is
 * refused too (`secretProblem`): the HTTP client would refuse the header on every call, with a
 * message that quotes the key.
 *
 * @param key - The MAGICLANE_SECRET_KEY value
 * @throws {Error} When the key cannot be sent in a header, or does not have the `mlsk_` prefix
 */
export function validateSecretKeyFormat(key: string): void {
  const problem = secretProblem('MAGICLANE_SECRET_KEY', key);
  if (problem) throw new ConfigError(problem);
  if (!key.startsWith(STYLES_API.KEY_PREFIX)) {
    throw new ConfigError(
      `MAGICLANE_SECRET_KEY does not look like a Magic Lane secret key, which starts with "${STYLES_API.KEY_PREFIX}". ` +
        `Create one under CLI & Access at ${KEY_HELP_URL}, ${KEY_LEVELS}, ` +
        'and set it in the environment (never in a tool argument).'
    );
  }
  if (key.length !== STYLES_API.KEY_LENGTH) {
    console.warn(
      `[WARN] MAGICLANE_SECRET_KEY does not look complete: it starts with "${STYLES_API.KEY_PREFIX}", but is not as long ` +
        'as a secret key. The portal will answer 401 key_invalid if it was cut short when it was pasted.'
    );
  }
}

/**
 * Environment configuration schema.
 *
 * - MAGICLANE_SECRET_KEY: the user's own secret key, with the portal levels of the toolsets used.
 *   Required for the styles and projects toolsets; a server that offers only offline_maps runs
 *   without it, and with "all" and no key the two portal toolsets are left out.
 *
 * The Styles Access API base URL is not configurable here; it is the constant
 * STYLES_API.BASE_URL in config/constants.ts.
 * - HTTP_TIMEOUT_SECONDS: positive integer, default 30: the timeout of one attempt of a request.
 *   At most 50 s of it is used (HTTP_CONFIG.CALL_BUDGET_MS, see defaultTimeoutMs in utils/requests.ts).
 * - VERBOSE: "true"/"1"/"yes"/"on" enable non-error logging.
 * - MAGICLANE_TOOLSETS: which groups of tools to offer ("styles", "projects", "offline_maps",
 *   comma-separated); unset, empty, only commas and spaces, or "all" means all of them. See
 *   config/toolsets.ts.
 * - MAGICLANE_FILES_DIR: optional; the one folder the file tools may read and write in (see
 *   utils/local-paths.ts). Must exist. Read where it is used, not kept in this configuration.
 * - MAGICLANE_OFFLINE_MAPS_API_KEY / MAGICLANE_OFFLINE_MAPS_SECRET: an application's API token and its secret, for the
 *   Offline Maps API only (the secret key is not sent there). Both or neither; without them the
 *   offline_maps toolset is left out. Like the secret key, they are never tool inputs and never logged.
 */
const envSchemaFor = (env: Readonly<Record<string, string | undefined>>): z.ZodType<Config> =>
  z.object({
    // Unset reads as empty. Whether the key is needed depends on the toolsets (see
    // parseEnvironment): the offline maps tools alone do not use it.
    MAGICLANE_SECRET_KEY: z.string().default(''),
    HTTP_TIMEOUT_SECONDS: z.coerce
      .number({ error: 'HTTP_TIMEOUT_SECONDS must be a number of seconds' })
      .int('HTTP_TIMEOUT_SECONDS must be an integer')
      .positive('HTTP_TIMEOUT_SECONDS must be a positive number of seconds')
      .default(30),
    VERBOSE: z
      .string()
      .default('false')
      .transform((v) => /^(true|1|yes|on)$/i.test(v)),
    MAGICLANE_TOOLSETS: z
      .string()
      .default('all')
      .transform((v, ctx) => {
        try {
          // The offline maps credentials come from the same environment as everything else here.
          return effectiveToolsets(parseToolsets(v), v, env);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
  });

/**
 * Parses the environment, or throws a ConfigError with one line per problem. Every message in
 * the schema names its variable, so none needs Zod's field path (which would also mislabel the
 * offline maps credentials, checked under MAGICLANE_TOOLSETS).
 *
 * @param env - The environment to read
 * @returns The validated configuration
 * @throws {ConfigError} If a variable is missing or wrong
 */
export function parseEnvironment(env: NodeJS.ProcessEnv): Config {
  const portalOff = withoutSecretKey(env);
  const parsed = envSchemaFor(env).safeParse(env);
  const filesDir = filesDirProblem(env);
  if (portalOff === 'required' || !parsed.success || filesDir) {
    const problems = [
      ...(portalOff === 'required' ? [KEY_REQUIRED] : []),
      ...(parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)),
      ...(filesDir ? [filesDir] : []),
    ];
    throw new ConfigError(problems.join('\n'));
  }
  return portalOff ? { ...parsed.data, MAGICLANE_TOOLSETS: [...portalOff] } : parsed.data;
}

/**
 * What a missing secret key means for the toolsets. The secret key is used with the developer
 * portal only, so a server that offers just the offline maps tools runs without one: nobody
 * has to create a portal key that is never used.
 *
 * @param env - The environment to read
 * @returns undefined when the key is set (or the toolsets cannot be read: the schema reports
 *   that); `'required'` when a portal toolset (styles, projects) was named, or nothing would
 *   be left to offer; otherwise the toolsets without the portal ones
 */
function withoutSecretKey(env: NodeJS.ProcessEnv): readonly Toolset[] | 'required' | undefined {
  if ((env.MAGICLANE_SECRET_KEY ?? '') !== '') return undefined;
  const raw = env.MAGICLANE_TOOLSETS;
  let toolsets: Toolset[];
  try {
    toolsets = effectiveToolsets(parseToolsets(raw), raw, env);
  } catch {
    return undefined;
  }
  const rest = toolsets.filter((toolset) => !PORTAL_TOOLSETS.includes(toolset));
  if (rest.length === toolsets.length) return rest;
  return rest.length === 0 || namesToolsets(raw) ? 'required' : rest;
}

/** An extension setting the MCPB loader left unfilled: `${user_config.<name>}` as literal text. */
const UNFILLED_SETTING = /^\$\{user_config\.[\w-]+\}$/;

/**
 * Removes the variables that still hold an unfilled extension setting. The MCPB loader replaces
 * `${user_config.<name>}` only for a setting that has a value or a default, and passes anything
 * else on as that literal text, which would then read as a folder name, a toolset or a key.
 * manifest.json gives every setting a default; this check is the fallback. Changes
 * `env` in place, so code that reads process.env later (MAGICLANE_FILES_DIR) sees the same.
 *
 * @param env - The environment to clean
 * @returns The names of the variables removed
 */
export function dropUnfilledSettings(env: NodeJS.ProcessEnv): string[] {
  const names = Object.keys(env)
    .filter((name) => UNFILLED_SETTING.test(env[name] ?? ''))
    .sort();
  for (const name of names) delete env[name];
  return names;
}

/** The folders of the user that an extension setting's default may name, and where each is under the home folder. */
const SYSTEM_FOLDERS: Readonly<Record<string, string>> = {
  HOME: '',
  DESKTOP: 'Desktop',
  DOCUMENTS: 'Documents',
  DOWNLOADS: 'Downloads',
};
const SYSTEM_FOLDER = /\$\{(HOME|DESKTOP|DOCUMENTS|DOWNLOADS)\}/g;

/** The default of the extension's "Folder for files" setting, as the MCPB loader passes it on. */
const EXTENSION_DEFAULT_FOLDER = '${DOCUMENTS}';

/**
 * Fills in a system folder that MAGICLANE_FILES_DIR still names as `${DOCUMENTS}` (or `${HOME}`,
 * `${DESKTOP}`, `${DOWNLOADS}`). The MCPB loader fills these in before it puts in a setting's
 * default, so the default of "Folder for files" arrives as that literal text. The folder is
 * taken under the home folder. Changes `env` in place.
 *
 * The variable is never dropped when that folder is not there: read as unset, it would let
 * the file tools use any path while the settings still show a folder. A missing folder stops
 * the server at startup, as any MAGICLANE_FILES_DIR that names none does (`filesDirProblem`).
 * Only the extension's own default is made when it is missing (a Documents folder kept
 * elsewhere, such as in a cloud drive): the extension must start with its defaults.
 *
 * @param env - The environment to change
 * @param home - The user's home folder; the system's own when not given
 * @returns A warning to print when the default folder was created, otherwise undefined
 */
export function expandSystemFolders(env: NodeJS.ProcessEnv, home?: string): string | undefined {
  const given = env[FILES_DIR_ENV] ?? '';
  // The home folder is asked for only when there is a name to fill in: for a user with no home
  // folder (HOME unset and no passwd entry, as in some containers) asking fails, and a server
  // that names no such folder must still start.
  const expanded = given.replace(SYSTEM_FOLDER, (_, name: string) =>
    join(home ?? homedir(), SYSTEM_FOLDERS[name] as string)
  );
  if (expanded === given) return undefined;
  env[FILES_DIR_ENV] = expanded;
  if (given !== EXTENSION_DEFAULT_FOLDER || statOrNothing(expanded) !== undefined) {
    return undefined;
  }
  try {
    mkdirSync(expanded, { recursive: true });
  } catch {
    // It could not be made: the startup check names the folder and stops the server.
    return undefined;
  }
  return (
    `[WARN] ${FILES_DIR_ENV} is the extension's default, and ${expanded} was not there: it was created, and the ` +
    'file tools read and write only in it. If your documents are kept elsewhere, choose that folder in the ' +
    'extension settings.'
  );
}

/**
 * The configuration the server starts with: unfilled extension settings removed (with a
 * warning naming them), a system folder in MAGICLANE_FILES_DIR filled in
 * ({@link expandSystemFolders}), then {@link parseEnvironment}.
 *
 * @param env - The environment to read; changed in place
 * @param home - The user's home folder; a parameter so tests need not use the real one
 * @throws {ConfigError} If a variable is missing or wrong
 */
export function loadConfig(env: NodeJS.ProcessEnv, home?: string): Config {
  const unfilled = dropUnfilledSettings(env);
  if (unfilled.length > 0) {
    console.warn(`[WARN] ${unfilled.join(', ')} held an extension setting that was not filled in; treated as unset.`);
  }
  const folderWarning = expandSystemFolders(env, home);
  if (folderWarning) console.warn(folderWarning);
  return parseEnvironment(env);
}

/** What a server whose configuration has a problem starts with: no tools, nothing to send. */
const NOTHING_CONFIGURED: Config = {
  MAGICLANE_SECRET_KEY: '',
  HTTP_TIMEOUT_SECONDS: 30,
  VERBOSE: false,
  MAGICLANE_TOOLSETS: [],
};

/**
 * The configuration the server starts with, or the problem that keeps it from offering its
 * tools. A ConfigError is kept, not thrown: the module is loaded with the server, so a throw
 * here would end the process before it could answer anything, and a client that does not show
 * the server's stderr (Claude Desktop running an extension) would only say that it could not
 * start. The stdio server then starts without its tools and reports the problem
 * (`config-problem-server.ts`); the HTTP server stops with it. Any other error is thrown.
 *
 * @param env - The environment to read; changed in place, as {@link loadConfig} does
 * @returns The configuration, and the problem when there is one
 */
export function startupConfig(env: NodeJS.ProcessEnv): { config: Config; problem?: ConfigError } {
  try {
    const loaded = loadConfig(env);
    if (loaded.MAGICLANE_SECRET_KEY !== '') validateSecretKeyFormat(loaded.MAGICLANE_SECRET_KEY);
    return { config: loaded };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { config: NOTHING_CONFIGURED, problem: error };
  }
}

const startup = startupConfig(process.env);

/**
 * Validated environment configuration. Parsed at module load so a problem is known at
 * startup, with a message that says where to create the key, rather than on the first tool
 * call. When there is a problem ({@link configProblem}), it offers no toolsets.
 *
 * Read from the process environment only. The server never loads a `.env` file itself: an
 * MCP client starts it in a folder of its own choosing, often the user's project, whose
 * `.env` was written for another program and could change this one (a
 * `NODE_TLS_REJECT_UNAUTHORIZED=0` there would turn off certificate checks on the requests
 * that carry the secret key). The npm scripts read this project's `.env` with Node's
 * `--env-file-if-exists`, and so does the test setup.
 *
 */
export const config: Config = startup.config;

/** Why the server cannot offer its tools, with one line per problem; undefined when it can. */
export const configProblem: ConfigError | undefined = startup.problem;

/** The validated configuration: what {@link parseEnvironment} returns. */
export interface Config {
  /** The secret key; empty when only the offline maps tools are offered. */
  MAGICLANE_SECRET_KEY: string;
  /** Timeout of one request attempt, in seconds. */
  HTTP_TIMEOUT_SECONDS: number;
  /** Whether info and debug lines are logged. */
  VERBOSE: boolean;
  /** The toolsets to offer, after the credentials that are set have been taken into account. */
  MAGICLANE_TOOLSETS: Toolset[];
}
