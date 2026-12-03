/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared settings for the MCP Inspector launchers (inspect-stdio.mjs, inspect-http.mjs).
 *
 * Inspector v2 notes:
 *   - one launcher, mode flag FIRST: `inspector --web ...` (browser UI, default),
 *     `--cli ...` (command line), `--tui ...` (terminal UI); everything after the
 *     mode flag is forwarded to that mode.
 *   - requires Node >= 22.19.0.
 */
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * npm spec of the Inspector the scripts run through npx: one exact version, the one the scripts
 * were tried with, so every system runs the same. A range would not do that: `cmd` on Windows
 * drops a `^`, and elsewhere npx takes a cached 2.x or the newest. Bump here only.
 */
export const INSPECTOR = '@modelcontextprotocol/inspector@2.13.0';

/** What Inspector v2 needs; above the project's own minimum (package.json "engines", 22.12). */
const MIN_NODE = [22, 19, 0];

/** Exits with a clear message when Node is older than the Inspector needs. */
export function requireNode(tag) {
  const have = process.versions.node.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i] > MIN_NODE[i]) return;
    if (have[i] < MIN_NODE[i]) {
      console.error(
        `[${tag}] The MCP Inspector needs Node ${MIN_NODE.join('.')} or newer; this is ${process.versions.node}. ` +
          'The server itself runs on Node 22.12 or newer.'
      );
      process.exit(1);
    }
  }
}

/** Splits the launcher arguments into the Inspector mode flag and the rest. */
export function splitMode(args) {
  const modes = ['--web', '--cli', '--tui'];
  const mode = args.find((a) => modes.includes(a)) ?? '--web';
  return { mode, rest: args.filter((a) => !modes.includes(a)) };
}

/**
 * The server settings the launcher passes on. The Inspector starts the server with a few
 * standard variables only (PATH, HOME, ...), not with the launcher's environment.
 */
export const SERVER_SETTINGS = [
  'MAGICLANE_SECRET_KEY',
  'MAGICLANE_OFFLINE_MAPS_API_KEY',
  'MAGICLANE_OFFLINE_MAPS_SECRET',
  'MAGICLANE_TOOLSETS',
  'MAGICLANE_FILES_DIR',
  'HTTP_TIMEOUT_SECONDS',
  'VERBOSE',
];

/**
 * The settings that .env does not already give the server: those set in the shell, with a
 * value that .env lacks or has differently (the shell wins, as with dotenv).
 *
 * @param shell - The environment the launcher was started in, before .env was read
 * @param file - What .env holds (dotenv's `parsed`), or an empty object
 * @returns `[name, value]` pairs, in the order of SERVER_SETTINGS
 */
export function settingsFromShell(shell, file) {
  return SERVER_SETTINGS.filter((name) => shell[name] && shell[name] !== file[name]).map((name) => [name, shell[name]]);
}

/**
 * Why the stdio server could not start with these settings, or undefined when it could: it
 * needs a secret key for the style and project tools, or the two offline maps credentials for
 * the offline maps tools alone. The server itself decides which tools it then offers.
 *
 * @param env - The settings, from the shell and .env
 * @returns What is missing or wrong, as a sentence
 */
export function credentialsProblem(env) {
  const key = env.MAGICLANE_SECRET_KEY;
  if (key) return key.startsWith('mlsk_') ? undefined : 'MAGICLANE_SECRET_KEY does not start with mlsk_.';
  if (env.MAGICLANE_OFFLINE_MAPS_API_KEY && env.MAGICLANE_OFFLINE_MAPS_SECRET) return undefined;
  return (
    'MAGICLANE_SECRET_KEY is not set, and neither are both MAGICLANE_OFFLINE_MAPS_API_KEY and ' +
    'MAGICLANE_OFFLINE_MAPS_SECRET, which are enough for the offline maps tools alone.'
  );
}

/** What to do about a setting from the shell that {@link envFileLine} cannot write. */
const ENV_FILE_ADVICE = 'Set it in .env or fix its value.';

/**
 * One line of an env file as Node's --env-file reads it. The value is quoted, so that spaces
 * and `#` stay part of it: in single quotes or backticks, which Node reads as written, or in
 * double quotes when it has both and no backslash (there Node turns \n into a line break).
 * A value with a line break, or one that no quoting can hold, throws, with what to do about it.
 */
export function envFileLine(name, value) {
  if (/[\r\n]/.test(value)) throw new Error(`${name} has a line break in it. ${ENV_FILE_ADVICE}`);
  const quote = ["'", '`', '"'].find((q) => !value.includes(q) && !(q === '"' && value.includes('\\')));
  if (quote === undefined) throw new Error(`${name} cannot be written to an env file. ${ENV_FILE_ADVICE}`);
  return `${name}=${quote}${value}${quote}`;
}

/** How the name of the folder that holds a user's private folders starts; the user's id follows. */
const PRIVATE_FOLDER = 'magiclane-inspect-';

/** The file in a private folder that holds the process number of the launcher it belongs to. */
const OWNER_FILE = 'launcher.pid';

/** Whether a process with this number runs (one that may not be signalled does). */
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** This process's user id; undefined on Windows, which has none. */
function ownUid() {
  return typeof process.getuid === 'function' ? process.getuid() : undefined;
}

/**
 * The folder that holds this user's private folders: in the temporary folder, named after the
 * user. The temporary folder is shared by every user of the computer (`/tmp`), so the private
 * folders are kept in one that only this user can open, and nothing else there is looked at.
 *
 * @param dir - The temporary folder
 * @param uid - The user's id; undefined on Windows, where the temporary folder is the user's own
 */
export function privateParent(dir = tmpdir(), uid = ownUid()) {
  return join(dir, `${PRIVATE_FOLDER}${uid ?? 'user'}`);
}

/**
 * Why something cannot be, or hold, this user's private folders, or undefined when it can: it
 * must be a folder, not a link, and on a system with user ids it must be this user's and closed
 * to everyone else. Another user may have made one under the expected name first.
 *
 * @param stats - What lstat says of it
 * @param uid - This user's id; undefined on Windows, where only the first rule applies
 */
export function privateFolderProblem(stats, uid) {
  if (stats.isSymbolicLink() || !stats.isDirectory()) return 'it is not a folder';
  if (uid === undefined) return undefined;
  if (stats.uid !== uid) return 'it belongs to another user';
  if ((stats.mode & 0o077) !== 0) return 'other users can open it';
  return undefined;
}

/**
 * The variable that names the temporary folder (`os.tmpdir()`): TMPDIR, but TEMP on Windows,
 * where Node reads TEMP and TMP and never TMPDIR.
 *
 * @param platform - The system; this one by default
 */
export function tempFolderVariable(platform = process.platform) {
  return platform === 'win32' ? 'TEMP' : 'TMPDIR';
}

/** {@link privateParent}, made when it is not there yet, and checked; throws when it is not fit. */
function openPrivateParent(dir) {
  const parent = privateParent(dir);
  try {
    mkdirSync(parent, { mode: 0o700 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const problem = privateFolderProblem(lstatSync(parent), ownUid());
  if (problem !== undefined) {
    throw new Error(
      `${parent} cannot hold the launcher's private files: ${problem}. ` +
        `Remove it, or set ${tempFolderVariable()} to a folder of your own.`
    );
  }
  return parent;
}

/**
 * Removes the private folders of launchers that ended without removing theirs. A launcher that
 * is killed outright runs no cleanup (`kill -9`, or `taskkill /F`, which is how `concurrently
 * -k` ends its commands on Windows), and its folder holds a key. Every folder names its
 * launcher; one whose launcher no longer runs is removed the next time a launcher starts.
 *
 * Only this user's {@link privateParent} is looked in, and only when it is fit to hold private
 * folders. In it, a folder that names no launcher, a link, a file, or a folder of another user
 * is left as it is, and a folder that cannot be removed is skipped.
 *
 * @param dir - The temporary folder; the system's by default
 * @returns How many folders were removed
 */
export function removeLeftPrivateFiles(dir = tmpdir()) {
  const parent = privateParent(dir);
  const uid = ownUid();
  let names;
  try {
    if (privateFolderProblem(lstatSync(parent), uid) !== undefined) return 0;
    names = readdirSync(parent);
  } catch {
    // Not there yet: nothing was left.
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const folder = join(parent, name);
    try {
      if (privateFolderProblem(lstatSync(folder), uid) !== undefined) continue;
      const pid = Number(readFileSync(join(folder, OWNER_FILE), 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0 || running(pid)) continue;
      rmSync(folder, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Names no launcher, or could not be removed: left for the user.
    }
  }
  return removed;
}

/**
 * Writes a file only this user can read (mode 0600, in a new folder of mode 0700, inside
 * {@link privateParent}). A secret goes to the Inspector or the server through such a file,
 * never on a command line, where other users of the computer can read it (`ps`). The folder
 * names this launcher, so that a later one can remove it if this one is killed before it does
 * ({@link removeLeftPrivateFiles}, which runs here first).
 *
 * @param name - The file's name
 * @param content - A function that returns the text; when it throws, nothing is left behind
 * @param dir - The temporary folder (tests); the system's by default
 * @returns The file's path and `remove`, which deletes the folder and may be called twice
 */
function writePrivateFile(name, content, dir) {
  const parent = openPrivateParent(dir);
  removeLeftPrivateFiles(dir);
  const folder = mkdtempSync(join(parent, 'launcher-'));
  const path = join(folder, name);
  const remove = () => rmSync(folder, { recursive: true, force: true });
  try {
    writeFileSync(join(folder, OWNER_FILE), String(process.pid), { mode: 0o600 });
    writeFileSync(path, content(), { mode: 0o600 });
  } catch (err) {
    remove();
    throw err;
  }
  return { path, remove };
}

/**
 * Server settings as a private file for Node's --env-file (see {@link writePrivateFile}).
 *
 * @param entries - `[name, value]` pairs
 */
export function writePrivateEnvFile(entries, dir = tmpdir()) {
  const text = () => `${entries.map(([name, value]) => envFileLine(name, value)).join('\n')}\n`;
  return writePrivateFile('server.env', text, dir);
}

/** The name of the HTTP server in the Inspector session config (`--server`). */
export const HTTP_SERVER_NAME = 'magiclane-devkit';

/** The address of the HTTP server when nothing sets another: the server's own default. */
export const DEFAULT_HTTP_URL = 'http://127.0.0.1:3000/mcp';

/**
 * The address of the HTTP server when MCP_HTTP_URL is not set: where a server started with the
 * same settings listens (MCP_HOST, and MCP_PORT or MCP_HTTP_PORT, as `resolveListenAddress`
 * reads them), so a server on another port or host is found. A server that listens on every
 * address (0.0.0.0 or ::) is reached on this computer; an IPv6 address is put in brackets.
 *
 * @param env - The settings, from the shell and .env
 * @returns The full /mcp address
 */
export function defaultHttpUrl(env) {
  const listens = env.MCP_HOST || '127.0.0.1';
  const everywhere = { '0.0.0.0': '127.0.0.1', '::': '::1' };
  const host = everywhere[listens] ?? listens;
  const port = env.MCP_PORT || env.MCP_HTTP_PORT || '3000';
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}/mcp`;
}

/** The host names, as a URL gives them, that name this computer: the secret key may go to these only. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * The key the HTTP launcher gives the Inspector for the server at `url`, or why it gives none.
 * MCP_AUTH_TOKEN when it is set, as the server then accepts only that. Otherwise the secret
 * key, but only for a server on this computer (127.0.0.1, localhost or [::1]): the server
 * accepts the secret key only when it listens there, and sent anywhere else, over plain http
 * too, the key would be given away. The host is read with the URL parser the Inspector uses.
 * An address that is not http or https is refused, with either key.
 *
 * @param env - The settings, from the shell and .env
 * @param url - The server's MCP endpoint
 * @returns `{ source, key }`: the variable the key comes from, and the key; or `{ problem }`, a sentence
 */
export function httpAccessKey(env, url) {
  let address;
  try {
    address = new URL(url);
  } catch {
    // Not a URL.
  }
  // The parser refuses an http or https address with no host, so such an address has one.
  if (address?.protocol !== 'http:' && address?.protocol !== 'https:') {
    return {
      problem: `MCP_HTTP_URL is not an http address. Set it to the full /mcp address of the server, such as ${DEFAULT_HTTP_URL}.`,
    };
  }
  const host = address.hostname;
  if (env.MCP_AUTH_TOKEN) return { source: 'MCP_AUTH_TOKEN', key: env.MCP_AUTH_TOKEN };
  if (!LOOPBACK_HOSTS.includes(host)) {
    return {
      problem:
        `The server at MCP_HTTP_URL (${host}) is not on this computer, and MCP_AUTH_TOKEN is not set. ` +
        "The secret key is sent only to 127.0.0.1, localhost or [::1]: set MCP_AUTH_TOKEN to that server's token.",
    };
  }
  if (!env.MAGICLANE_SECRET_KEY) {
    return {
      problem:
        'MAGICLANE_SECRET_KEY is not set. Add it to a .env file in the project root ' +
        '(MAGICLANE_SECRET_KEY=mlsk_...) or set it in your shell before launching.',
    };
  }
  return { source: 'MAGICLANE_SECRET_KEY', key: env.MAGICLANE_SECRET_KEY };
}

/**
 * An Inspector session config (`--config`) for the HTTP server as a private file: its address
 * and the access key header, which would otherwise be a `--header` on the command line.
 */
export function writePrivateHttpConfig(url, accessKey, dir = tmpdir()) {
  const config = {
    mcpServers: { [HTTP_SERVER_NAME]: { type: 'http', url, headers: { 'magiclane-access-key': accessKey } } },
  };
  return writePrivateFile('mcp.json', () => `${JSON.stringify(config, null, 2)}\n`, dir);
}

/**
 * Runs the Inspector through npx; arguments are joined for the shell (cmd, PowerShell or bash).
 * Nothing secret may be among them. `cleanup` runs once when the Inspector ends, also on Ctrl+C
 * or when the launcher is told to stop.
 */
export function runInspector(tag, mode, args, cleanup = () => {}) {
  const command = ['npx -y', INSPECTOR, mode, ...args].join(' ');
  // The command runs in a shell, which starts npx, which starts the Inspector. Given a process
  // group of their own, the three can be ended together. Not on Windows, which has none, and
  // not for the terminal UI, which must stay in the group that reads the keyboard.
  const grouped = process.platform !== 'win32' && mode !== '--tui';
  const child = spawn(command, { stdio: 'inherit', shell: true, detached: grouped });
  process.on('exit', cleanup);
  // Ctrl+C: wait for the Inspector to end, so the file outlives the session. In a group of its
  // own the Inspector does not get the terminal's Ctrl+C, so it is passed on.
  process.on('SIGINT', () => {
    if (grouped) endInspector(child, 'SIGINT', grouped);
  });
  // SIGQUIT (Ctrl+\) and SIGBREAK (Ctrl+Break on Windows) end the launcher like the others:
  // without a handler they would end it at once, with the key file left behind.
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGBREAK']) {
    process.on(signal, () => {
      endInspector(child, 'SIGTERM', grouped);
      process.exit(1);
    });
  }
  child.on('exit', (code) => process.exit(code ?? 0));
  child.on('error', (err) => {
    console.error(`[${tag}] Failed to launch the inspector: ${err.message}`);
    process.exit(1);
  });
}

/**
 * Ends the Inspector with everything it started. A signal to the child alone reaches only the
 * shell the command runs in, and npx and the Inspector would run on.
 *
 * @param child - The process `spawn` returned
 * @param signal - The signal to send
 * @param grouped - Whether the child has a process group of its own
 * @param platform - The system; a parameter for tests
 */
export function endInspector(child, signal, grouped, platform = process.platform) {
  if (child.pid === undefined) return;
  if (platform === 'win32') {
    // /T: the process and every process it started.
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    // A negative number names the whole group.
    if (grouped) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // It has ended already.
  }
}
