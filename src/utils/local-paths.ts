/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomBytes } from 'node:crypto';
import { access, constants, link, lstat, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { OFFLINE_MAPS_API } from '../config/constants.js';
import type { ErrorResponse } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import { errorKind, errorMessage } from './errors.js';
import { createErrorResponse } from './requests.js';

/**
 * Checks on a file path that comes from a tool call.
 *
 * A path in a tool call is written by the model, and a model can be steered by text it has
 * read. By default the tools use the path they are given, anywhere on the machine; these
 * checks remove what no user wants from any path: a path on another machine, the silent
 * replacement of a file that is already there, and a write that can be seen to fail before
 * anything is asked of the portal.
 *
 * MAGICLANE_FILES_DIR narrows that: when it names a folder, every path from a tool call, read
 * or written, must be inside it, and a relative path is taken from it. `overwrite: true` is
 * the model's own word, so the folder is what keeps a misled model from replacing a file
 * elsewhere on the machine.
 */

/** The variable that names the one folder file tools may use. */
export const FILES_DIR_ENV = 'MAGICLANE_FILES_DIR';

/**
 * The folder MAGICLANE_FILES_DIR names, as an absolute path; undefined when it is unset or empty.
 *
 * @param env - Where the variable is read; a parameter so tests need not change the real one
 */
export function filesDir(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const value = (env[FILES_DIR_ENV] ?? '').trim();
  return value === '' ? undefined : resolve(value);
}

/**
 * What is at `path`, or undefined when nothing is there or it cannot be looked at. Not the
 * system call's own "no error for a missing entry": on some Node versions (22.12 among them)
 * that still throws for a path that leads through a file (ENOTDIR).
 *
 * @param path - The path to look at
 */
export function statOrNothing(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Why MAGICLANE_FILES_DIR cannot be used as it is, or undefined when it can (or is not set):
 * it must name a folder that exists. Checked at startup, so a typing mistake does not turn
 * into every file tool refusing every path.
 *
 * @param env - Where the variable is read
 */
export function filesDirProblem(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const dir = filesDir(env);
  if (dir === undefined) return undefined;
  const there = statOrNothing(dir);
  if (there?.isDirectory()) return undefined;
  return `${FILES_DIR_ENV} must name a folder that exists; "${dir}" ${there ? 'is not a folder' : 'does not exist'}.`;
}

/**
 * The real location of a path that may not exist yet: links are followed in the part of it
 * that exists, and the rest is added as written. So a link inside the allowed folder that
 * points out of it is seen for where it leads.
 *
 * A link to something that is not there counts as missing here, and is added as written: where
 * it would lead is not known. What appears there later decides where a read or a write through
 * it goes, so the callers that guard MAGICLANE_FILES_DIR do not rely on this alone:
 * {@link resolveLocalPath} refuses a path through such a link when a files folder is set, and
 * {@link writeTargetAt} looks at where a write would go once more as the last of its checks
 * (for a map, after the catalog was read). The tools make folders and files, never links, so
 * nothing a tool call does can make a path that passed these checks lead elsewhere. A link that
 * another program puts on the way or changes after them is not guarded against: the read or the
 * write then goes where the link leads.
 *
 * @param abs - The absolute path
 * @param real - How a path that exists is resolved. The system's own way
 *   (`realpathSync.native`) also gives a Windows short name (`CLAUDE~1`) its full name.
 */
function realLocation(abs: string, real: (path: string) => string = realpathSync): string {
  const missing: string[] = [];
  let at = abs;
  // Up to the nearest part that exists; at the latest the root (a drive that is not there has none).
  while (!existsSync(at) && dirname(at) !== at) {
    missing.unshift(basename(at));
    at = dirname(at);
  }
  return join(existsSync(at) ? real(at) : at, ...missing);
}

/**
 * The part of `abs` that is a link leading nowhere (to something that is not there, or to a
 * loop of links), or undefined when there is none. Everything below such a link is missing too,
 * so it is found on the way up to the nearest part that is there.
 *
 * @param abs - The absolute path
 */
function linkToNothing(abs: string): string | undefined {
  for (let at = abs; !existsSync(at); at = dirname(at)) {
    if (isLink(at)) return at;
    // At the root, nothing of the path is there, as on a drive that is not there.
    if (dirname(at) === at) return undefined;
  }
  return undefined;
}

/** Whether `path` itself is a link, wherever it leads; false when it cannot be looked at. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Whether `path` is `dir` itself or inside it. A path outside goes up first: its way from `dir`
 * is `..` or starts with `..` and a separator. A name that merely starts with two dots, such
 * as `..notes.json`, is a file like any other.
 */
function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Whether `path` is the folder `dir` itself or inside it, comparing their names exactly. {@link inside}
 * cannot decide that on Windows, where `relative` compares in lower case: a sibling folder that
 * differs only in case, in a folder made case-sensitive (by WSL, or on a share), or by a letter
 * that lower-cases to another (the Kelvin sign `K` to `k`), would pass for the folder.
 *
 * @param dir - The folder, absolute and resolved
 * @param path - The path, absolute and resolved
 * @param separator - The system's separator; a parameter so that both kinds are tested on any one
 */
export function insideFolder(dir: string, path: string, separator: string = sep): boolean {
  return path === dir || path.startsWith(dir.endsWith(separator) ? dir : dir + separator);
}

/**
 * Whether `abs` leads inside the files folder `allowed`. Both are taken to where they really lead
 * by the system's own resolution (`realpathSync.native`), which gives every folder that exists
 * its name as stored, whatever case it was written in, and are then compared exactly
 * ({@link insideFolder}).
 */
function inFilesFolder(allowed: string, abs: string): boolean {
  return insideFolder(realLocation(allowed, realpathSync.native), realLocation(abs, realpathSync.native));
}

/** A path a tool may write to. */
export interface WriteTarget {
  /** The absolute path. */
  abs: string;
  /**
   * `wx`: create a new file only, so one that appears meanwhile is kept. `w`: the file may be
   * replaced (`overwrite: true`). Either way {@link writeLocalFile} writes a new file beside the
   * target first.
   */
  flag: 'w' | 'wx';
}

/** The system's code of a failure, such as EEXIST; undefined when it has none. */
function failureCode(err: unknown): unknown {
  return (err as { code?: unknown } | null)?.code;
}

/**
 * Whether a failed look at a path says only that nothing is there: no such entry (ENOENT), or a
 * part of the way that is a file (ENOTDIR). Any other failure (a name too long, a loop of links,
 * no permission, a character no path may hold) says the path cannot be used.
 */
function notThere(err: unknown): boolean {
  const code = failureCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Gives the finished temporary file the name of a new file, which must still be free. A hard
 * link does that in one step and fails with EEXIST when the name is taken. On a file system
 * without hard links the data is written straight to the name instead, still only if it is
 * free, and what that write leaves when it fails is removed: this call created it.
 *
 * @throws EEXIST when a file has appeared under the name, which is then kept as it is
 */
async function createFrom(temp: string, abs: string, data: string | Uint8Array, mode: number): Promise<void> {
  try {
    await link(temp, abs);
    return;
  } catch (err) {
    if (failureCode(err) === 'EEXIST') throw err;
  }
  try {
    await writeFile(abs, data, { flag: 'wx', mode, flush: true });
  } catch (err) {
    if (failureCode(err) !== 'EEXIST') await rm(abs, { force: true });
    throw err;
  }
}

/**
 * How a temporary file that could not be removed is opened to empty it: for writing, never
 * through a link put under its name, and without waiting on a pipe put there. Windows has
 * neither flag: they are undefined there, which `|` takes as 0, and {@link emptyTemp} then
 * relies on what it compares alone.
 */
const EMPTY_FLAGS = constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Empties a temporary file through an open handle, and only while it is still the file the
 * write made: a regular file with no other name. Whoever can write to its folder may have put
 * a link to another file under its name meanwhile, and emptying by the name would empty that
 * file. So the file is looked at, opened (never through a link where the system allows it),
 * and looked at again through the handle: it must be the same file, still with one name.
 *
 * @returns Whether it was emptied; false leaves it as it is
 * @throws When it cannot be looked at or opened
 */
async function emptyTemp(temp: string): Promise<boolean> {
  const seen = await lstat(temp);
  if (!seen.isFile() || seen.nlink !== 1) return false;
  const handle = await open(temp, EMPTY_FLAGS);
  try {
    if (identity(await handle.stat()) !== identity(seen)) return false;
    await handle.truncate(0);
    return true;
  } finally {
    await handle.close();
  }
}

/** Which file `stats` describe (its device and number there), and how many names it has. */
function identity(stats: Stats): string {
  return `${stats.dev}:${stats.ino}:${stats.nlink}`;
}

/**
 * Removes the temporary file of a write. A removal that fails must not pass for the write's own
 * failure, nor leave the data (an API key, for one) in a file nobody knows of. So it is tried,
 * and when the write itself had failed and the file stays, the file is emptied instead
 * ({@link emptyTemp}): it is then a file of its own. After a write that worked it is never
 * emptied, as it may be a second name of the new file. A file that cannot be emptied, or is no
 * longer the one the write made, is left as it is and named.
 *
 * @param temp - The temporary file
 * @param empty - Whether to empty a file that cannot be removed
 * @returns What became of it
 */
async function discardTemp(temp: string, empty: boolean): Promise<'removed' | 'emptied' | 'left'> {
  try {
    await rm(temp, { force: true });
    return 'removed';
  } catch {
    if (!empty) return 'left';
  }
  try {
    return (await emptyTemp(temp)) ? 'emptied' : 'left';
  } catch {
    return 'left';
  }
}

/**
 * Writes `data` to a target from {@link resolveWritePath}, creating the folders in between.
 *
 * The data always goes to a temporary file beside the target first, so a write that fails
 * partway (a full disk, a size limit) leaves nothing under the target's name: no truncated new
 * file that would block the next try, and an old file still whole. A new file then gets its
 * name only if the name is still free ({@link createFrom}). A file that is replaced gets the
 * temporary file renamed over it, so a hard link to a file elsewhere stays pointing at that
 * file, unchanged; a link put in the file's place during the request is replaced, not
 * followed; and the new file has `mode` from its creation, not the old file's permissions.
 *
 * The temporary file is removed afterwards ({@link discardTemp}). When that fails, the write's
 * own outcome still stands, and the file is named: in the error of a write that failed, or as
 * the return value of one that worked.
 *
 * @param target - Where and how to write
 * @param data - The content
 * @param mode - Permissions of the new file (before the umask); 0o600 for a secret
 * @returns Undefined; or, after a write that worked, the temporary file that could not be
 *   removed, which holds the same data
 * @throws When the folder or the file cannot be written, or a new file's name has been taken
 *   (EEXIST); what was under the name is then unchanged. The error keeps its code, and names
 *   the temporary file when that could not be removed.
 */
export async function writeLocalFile(
  target: WriteTarget,
  data: string | Uint8Array,
  mode = 0o666
): Promise<string | undefined> {
  const folder = dirname(target.abs);
  await mkdir(folder, { recursive: true });
  // A short name of fixed length, not one built on the target's: a target whose name is close
  // to the system's limit (255 bytes) would otherwise get a temporary name that is too long.
  const temp = join(folder, `.tmp-${randomBytes(6).toString('hex')}`);
  let failure: { err: unknown } | undefined;
  try {
    // flush: the content is on the disk before the name points at it, so a crash leaves no empty file.
    await writeFile(temp, data, { flag: 'wx', mode, flush: true });
    if (target.flag === 'w') await rename(temp, target.abs);
    else await createFrom(temp, target.abs, data, mode);
  } catch (err) {
    failure = { err };
  }
  const fate = await discardTemp(temp, failure !== undefined);
  if (!failure) return fate === 'removed' ? undefined : temp;
  if (fate === 'removed') throw failure.err;
  throw Object.assign(
    new Error(
      `${errorMessage(failure.err)}; the temporary file ${temp} could not be removed` +
        (fate === 'emptied' ? ', and was emptied instead' : ' and may hold the data: delete it'),
      { cause: failure.err }
    ),
    { code: failureCode(failure.err) }
  );
}

/**
 * JSON files that other programs run commands from, or load code or servers from: a package
 * manager's scripts, an editor's tasks, a tool's hooks, an MCP client's server list. Compared
 * as {@link folded} names. A style is never saved under one of these names: its content is the
 * model's to choose, so the file would carry whatever a misled model put in the style.
 */
// cspell:ignore launchsettings lefthook cline cdktf devbox opencode
const COMMAND_CARRYING_NAMES: ReadonlySet<string> = new Set([
  // Package managers and task runners
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'composer.json',
  'deno.json',
  'bower.json',
  'nodemon.json',
  'turbo.json',
  'nx.json',
  'project.json',
  'lerna.json',
  'angular.json',
  'ecosystem.json',
  'ecosystem.config.json',
  'lefthook.json',
  'hooks.json',
  'workspace.json',
  'devbox.json',
  // Notebooks and infrastructure tools: Jupyter starts a kernel spec's argv, the CDK runs its app
  'kernel.json',
  'cdk.json',
  'cdktf.json',
  // Editors, containers and deployment
  'tasks.json',
  'launch.json',
  'settings.json',
  'devcontainer.json',
  'launchsettings.json',
  'compose.json',
  'docker-compose.json',
  'firebase.json',
  'vercel.json',
  'now.json',
  'wrangler.json',
  'app.json',
  // MCP clients and extensions
  'mcp.json',
  'mcp_settings.json',
  'cline_mcp_settings.json',
  'claude_desktop_config.json',
  'crush.json',
  'opencode.json',
  'manifest.json',
]);

/** Jupyter's configuration files (`jupyter_server_config.json` and the like), which can name commands to run. */
const JUPYTER_CONFIG = /^jupyter(?:_\w+)?_config\.json$/;

/**
 * Characters that show as nothing: format characters and the default-ignorable code points. Some
 * file systems skip them when they compare names (HFS+, and Linux casefold folders on older
 * kernels), so `pack\u200Cage.json` would open as `package.json` there. A style is never saved
 * under a name that holds one.
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/**
 * The folders where a user's programs keep the settings they act on, beside the folders whose
 * name starts with a dot: `~/Library` on macOS (Jupyter's kernels, iTerm2's dynamic profiles,
 * every app's Application Support), `%APPDATA%`, `%LOCALAPPDATA%` and `%PROGRAMDATA%` on Windows
 * (Jupyter, Windows Terminal's fragments, the Startup folder), and the XDG config, data and
 * state folders elsewhere when they are set (their defaults start with a dot). Some of them load
 * every JSON file they hold, whatever its name.
 *
 * @param platform - The system
 * @param env - The environment the Windows and XDG folders are read from
 * @param home - The home folder; asked for only on macOS
 * @returns The absolute folders
 */
export function settingsFolders(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: () => string = homedir
): string[] {
  const folders =
    platform === 'darwin'
      ? [join(home(), 'Library')]
      : (platform === 'win32'
          ? ['APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA']
          : ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']
        ).map((name) => env[name] ?? '');
  return folders.filter((folder) => folder !== '' && isAbsolute(folder));
}

/**
 * How the name of an info file of `download_offline_map` ends (`<map>.part.json`). That tool
 * takes the partial file beside such a file for its own, and empties it to start again.
 */
const PARTIAL_INFO_NAME_END = OFFLINE_MAPS_API.PARTIAL_SUFFIX + OFFLINE_MAPS_API.PARTIAL_INFO_SUFFIX;

/**
 * A file or folder name as a file system that ignores case compares it: letters that are other
 * forms of the same letter are made one (the long s `ſ` is an `s`, a full-width dot is a dot),
 * then all are lower case. On such a system `PACKAGE.JSON` opens `package.json`, and so does
 * a name that spells it with such letters.
 */
function folded(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}

/** The folders and the file of `path`, from `from` when that is given, otherwise from the root. */
function partsOf(path: string, from: string | undefined): string[] {
  // Both are absolute and resolved, so the parts are divided by this system's separator.
  return (from === undefined ? path : relative(from, path)).split(sep);
}

/**
 * The folders and the file of a path as written that lie inside a folder: what follows the
 * shortest beginning of the path that leads into that folder. The beginning need not be
 * spelled as the folder is: `/home/me/Documents` leads into `/var/home/me/Documents` where
 * `/home` is a link to `/var/home`, and so does a link from elsewhere into the folder. Taken
 * from the folder's own spelling instead, such a path would start with `..`.
 *
 * @param abs - The absolute path as written, whose real location is inside the folder
 * @param realFolder - The folder's real location
 */
function writtenInside(abs: string, realFolder: string): string[] {
  // Every beginning of the path, from the root to the whole of it.
  const beginnings = [abs];
  while (dirname(beginnings[0] as string) !== beginnings[0]) beginnings.unshift(dirname(beginnings[0] as string));
  // One of them leads into the folder, the whole path at the latest: its real location is inside.
  const entry = beginnings.find((at) => inside(realFolder, realLocation(at, realpathSync.native))) as string;
  return partsOf(abs, entry);
}

/**
 * One text for every way a file can be named, for telling whether two paths are the same file:
 * its real location (links followed in the part that exists), and on the systems whose file
 * systems ignore case (Windows, macOS) compared as they compare names. Where the real location
 * cannot be found, the path as it is.
 *
 * @param abs - An absolute path
 * @param platform - The system; a parameter so that both kinds are tested on any one
 * @param real - How a path that exists is resolved (see {@link realLocation})
 */
export function sameFileKey(
  abs: string,
  platform: NodeJS.Platform = process.platform,
  real?: (path: string) => string
): string {
  let location: string;
  try {
    location = realLocation(abs, real);
  } catch {
    // Not to be resolved now (no permission, or gone in between): the path names it as well as anything.
    location = abs;
  }
  return platform === 'win32' || platform === 'darwin' ? folded(location) : location;
}

/**
 * Why a style may not be downloaded to this path, or undefined when it may.
 *
 * `download_style` writes what the portal holds for a style, and a style holds what the model
 * sent: unknown keys and layer names are kept as they are. A JSON file under the right name is
 * therefore a way to hand commands to another program, which runs them the next time it reads
 * the file. These places are refused:
 *
 * - a file other programs run commands from ({@link COMMAND_CARRYING_NAMES}, and Jupyter's
 *   configuration files), wherever it is;
 * - the info file of a map download (`<map>.part.json`), which `download_offline_map` acts on;
 * - any folder or file whose name starts with a dot (`.vscode/tasks.json`, `.mcp.json`,
 *   `.claude/settings.local.json`): that is where programs keep the settings they act on. With
 *   a MAGICLANE_FILES_DIR this holds for what is inside that folder, which is often a project's
 *   folder or the user's documents; the way to the folder itself is the user's choice. Without
 *   one it holds for what is inside the folder the server was started in, for the same reason
 *   (a project kept under `.claude/…` could otherwise save no style at all), and for
 *   the whole of a path that leads elsewhere;
 * - the same part of a path when a name in it holds a character that shows as nothing
 *   ({@link INVISIBLE}), which some file systems skip when they compare names;
 * - anything inside the folders where programs keep their settings without a dot
 *   ({@link settingsFolders}), unless MAGICLANE_FILES_DIR is itself in that folder (the user's
 *   choice) or the path is in the temporary folder, which `%LOCALAPPDATA%` holds on Windows.
 *
 * The dot is looked for in the path as written and in the place it leads to, so neither a link
 * nor a Windows short name (`CLAUDE~1` for `.claude`) hides such a folder. Of the path as
 * written, what counts is what follows the point where it enters the folder, however that
 * point is spelled ({@link writtenInside}).
 *
 * API key files and offline maps carry content the model does not choose, and need no such rule.
 *
 * @param abs - The absolute path, as {@link resolveWritePath} returns it
 * @param allowed - The one folder paths must stay in (MAGICLANE_FILES_DIR); undefined for none
 * @param cwd - The folder the server was started in, from which a relative path is taken
 * @param settings - The folders where programs keep their settings ({@link settingsFolders})
 * @param temporary - The temporary folder, where nothing is refused for being in a settings folder
 * @returns A sentence for the model, or undefined
 */
export function styleDownloadPathProblem(
  abs: string,
  allowed: string | undefined = filesDir(),
  cwd: string = process.cwd(),
  settings: readonly string[] = settingsFolders(),
  temporary: string = tmpdir()
): string | undefined {
  const name = basename(abs);
  if (COMMAND_CARRYING_NAMES.has(folded(name)) || JUPYTER_CONFIG.test(folded(name))) {
    return (
      `${abs} was not written: other programs run commands from a file named ${name}, and a style is never ` +
      'saved under such a name. Use another file name, for example one that names the style.'
    );
  }
  if (folded(name).endsWith(PARTIAL_INFO_NAME_END)) {
    return (
      `${abs} was not written: download_offline_map keeps what it knows of a partial download in a file whose ` +
      `name ends in ${PARTIAL_INFO_NAME_END}, and a style is never saved under such a name. Use another file name.`
    );
  }
  // The folder whose inside is looked at: the files folder, or the one the server was started
  // in. A path that does not lead into it is looked at whole. Whether it does is judged by where
  // the path really leads, not by how it is spelled: the same folder can be reached under
  // another name (a home folder that is a link), and its spelling is then not the folder's.
  const real = realLocation(abs, realpathSync.native);
  const folder = realLocation(allowed ?? cwd, realpathSync.native);
  const realFrom = inside(folder, real) ? folder : undefined;
  const written = realFrom === undefined ? partsOf(abs, undefined) : writtenInside(abs, realFrom);
  const parts = [...written, ...partsOf(real, realFrom)];
  const orSetFolder =
    allowed === undefined ? `, or have the user set ${FILES_DIR_ENV} to the folder for style files.` : '.';
  const unseen = parts.join('').match(INVISIBLE);
  if (unseen) {
    const code = (unseen[0].codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0');
    return (
      `${abs} was not written: a name in it holds a character that shows as nothing (U+${code}), and some file ` +
      'systems skip such characters when they compare names, so the file could open as another. Use a name without one.'
    );
  }
  const temp = realLocation(temporary, realpathSync.native);
  const settingsFolder = settings.find((dir) => {
    const at = realLocation(dir, realpathSync.native);
    return inside(at, real) && !(allowed !== undefined && inside(at, folder)) && !inside(temp, real);
  });
  if (settingsFolder !== undefined) {
    return (
      `${abs} was not written: it is in ${settingsFolder}, where programs keep the settings they act on, and some ` +
      'of them load every JSON file there. Use another folder, such as one in Documents' +
      orSetFolder
    );
  }
  const hidden = parts.find((part) => folded(part).startsWith('.'));
  if (hidden === undefined) return undefined;
  return (
    `${abs} was not written: ${hidden} starts with a dot, and programs keep the settings they act on in such ` +
    'folders and files. Use a path without one' +
    orSetFolder
  );
}

/** A refused path, as a validation error. */
function refused(reason: string): ErrorResponse {
  return createErrorResponse(reason, 400, { code: 'validation' });
}

/**
 * The refusal of a new file at `abs` because the system will not look at `part`, a folder on
 * the way to it. The failure is named by its kind and code, not its message.
 */
function systemRefuses(abs: string, part: string, err: unknown): ErrorResponse {
  return refused(`${abs} cannot be created: the system refuses ${part} (${errorKind(err)}).`);
}

/** How a network or device path starts on Windows: two separators, of either kind. */
const NETWORK_PATH = /^[\\/]{2}/;

/**
 * How a path starts that a shell would take from a home folder: `~` alone, or a first folder
 * `~` or `~user` (a separator of either kind after it), after any spaces. No system does that
 * itself: such a path is relative, and would be written into a new folder named so.
 */
const HOME_SHORTHAND = /^\s*~(?:[^\\/]*[\\/]|$)/;

/** The most characters (UTF-16 units) a file or folder name may have on Windows. */
const WINDOWS_NAME_MAX = 255;

/** A character no file or folder name may hold on Windows: one of these, or a control character. */
// eslint-disable-next-line no-control-regex
const NOT_IN_WINDOWS_NAMES = /[<>"|?*\x00-\x1F]/;

/**
 * Why Windows cannot use `input` as a path, or undefined when it can: a file or folder name in
 * it is too long, or holds a character no name may hold. Windows reports such a path as missing,
 * not as wrong, so {@link writeTargetAt} would take it for a new file, and an API key would be
 * created for a file that can never be written. Read from the text alone; the way the path
 * starts (a drive, or the share of a network path) is not a name.
 *
 * @param input - The path as the tool received it
 * @returns The end of a sentence for the model, or undefined
 */
function windowsNameProblem(input: string): string | undefined {
  const names = input.slice(win32.parse(input).root.length).split(/[\\/]/);
  if (names.some((name) => name.length > WINDOWS_NAME_MAX)) {
    return (
      `a file or folder name in it is longer than ${WINDOWS_NAME_MAX} characters, the most Windows allows. ` +
      'Use a shorter name.'
    );
  }
  if (names.some((name) => NOT_IN_WINDOWS_NAMES.test(name))) {
    return 'Windows allows none of < > " | ? * or a control character in a file or folder name. Use another name.';
  }
  return undefined;
}

/** The most bytes (UTF-8) a file or folder name may have off Windows: NAME_MAX on Linux, and what APFS allows. */
const NAME_MAX_BYTES = 255;

/**
 * Why a system other than Windows cannot use `input` as a path, or undefined when it can: a file
 * or folder name in it is longer than {@link NAME_MAX_BYTES} bytes. Below a folder that exists
 * the system says so itself, but below one still to be made it reports only that the folder is
 * missing, so {@link writeTargetAt} would take the path for a new file, and an API key would be
 * created for a file that can never be written. Read from the text alone. There a backslash is
 * part of a name, so only `/` separates names.
 *
 * @param input - The path as the tool received it
 * @returns The end of a sentence for the model, or undefined
 */
function posixNameProblem(input: string): string | undefined {
  if (!input.split('/').some((name) => Buffer.byteLength(name) > NAME_MAX_BYTES)) return undefined;
  return (
    `a file or folder name in it is longer than ${NAME_MAX_BYTES} bytes, the most this system allows. ` +
    'Use a shorter name.'
  );
}

/**
 * The folders under which a system mounts other machines by itself when a path there is looked
 * up: `/net/<host>/…` is the automounter's on macOS by default, and on a Linux system set up
 * so, and macOS mounts servers under `/Network`. macOS compares names whatever their case.
 *
 * @param platform - The system the server runs on
 */
function automountRoots(platform: NodeJS.Platform): readonly string[] {
  return platform === 'darwin' ? ['/net', '/network'] : ['/net'];
}

/**
 * The automount folder ({@link automountRoots}) a path is in, or undefined when it is in none.
 * Read from the path as text, with its `..` segments worked out, so that nothing is looked up:
 * looking a path up there is what mounts the other machine.
 *
 * @param path - A path, absolute or relative to `from`
 * @param from - The folder a relative path is taken from
 * @param platform - The system the server runs on, never Windows
 */
function automountRoot(path: string, from: string, platform: NodeJS.Platform): string | undefined {
  const abs = posix.resolve(from, path);
  const compared = platform === 'darwin' ? abs.toLowerCase() : abs;
  return automountRoots(platform).find((root) => compared === root || compared.startsWith(`${root}/`));
}

/**
 * Turns a path from a tool call into an absolute path, or refuses it.
 *
 * On Windows a network or device path (`\\server\share`, `//server/share`, `\\?\…`, `\\.\…`)
 * is refused without being opened: opening one makes the system sign in to another machine,
 * which can hand the user's network credentials to whoever runs it. The one exception is a
 * path inside a MAGICLANE_FILES_DIR that is itself such a path: that share is the user's
 * choice. On other systems two leading slashes are an ordinary local path, and what is refused
 * there, in the same way and with the same exception, is a path under a folder where the system
 * mounts other machines by itself ({@link automountRoots}): a key file written to `/net/<host>/…`
 * would be written to that host. A relative path is
 * taken from the working directory, or from the MAGICLANE_FILES_DIR folder when that is set; a
 * path that leaves that folder, by its own segments or through a link, is refused.
 *
 * A path whose first folder is `~` or `~user`, or that is `~` alone, is refused on every system
 * ({@link HOME_SHORTHAND}): the model means a home folder, and the file would land in a new
 * folder named so instead. A file name that merely starts with `~` (`~backup.json`) is a name
 * like any other, and a folder that really is named `~` is reached as `./~/…`. A path with a
 * name the system cannot use is refused too ({@link windowsNameProblem} on Windows,
 * {@link posixNameProblem} elsewhere).
 *
 * When a files folder is set, a path through a link to something that is not there is refused
 * ({@link linkToNothing}): where it leads would be decided by what appears there later, outside
 * the folder as well as inside, and nothing can be read or written through it now anyway.
 *
 * @param input - The path as the tool received it
 * @param platform - The system the server runs on; a parameter so tests can check each rule anywhere
 * @param allowed - The one folder paths must stay in (MAGICLANE_FILES_DIR); undefined for none
 * @returns The absolute path, or a `validation` error for the model
 */
export function resolveLocalPath(
  input: string,
  platform: NodeJS.Platform = process.platform,
  allowed: string | undefined = filesDir()
): string | ErrorResponse {
  const outside = (): ErrorResponse =>
    refused(
      `"${input}" is outside ${allowed}, the only folder this server's file tools may use (${FILES_DIR_ENV}). ` +
        'Use a path inside it; a relative path is taken from that folder.'
    );
  if (HOME_SHORTHAND.test(input)) {
    return refused(
      `"${input}" was not used: ~ does not stand for a home folder here. ` +
        (allowed === undefined
          ? `Give an absolute path, or one relative to the server's working directory, ${process.cwd()}.`
          : `Give a path inside ${allowed}; a relative path is taken from that folder.`)
    );
  }
  if (platform === 'win32' && NETWORK_PATH.test(input)) {
    // The files folder is the user's own choice, a share included (a Documents folder kept on a
    // file server): a path into it opens no machine the user did not name. Whether it is one
    // is read from the two paths as text, so that nothing is opened to find out.
    if (allowed === undefined || !NETWORK_PATH.test(allowed)) {
      return refused(
        `"${input}" is a network or device path, which this server does not open. Use a path on this computer.`
      );
    }
    const rel = win32.relative(win32.resolve(allowed), win32.resolve(input));
    if (rel === '..' || rel.startsWith('..\\') || win32.isAbsolute(rel)) return outside();
  }
  if (platform !== 'win32') {
    const root = automountRoot(input, allowed ?? process.cwd(), platform);
    // As for a share on Windows: a files folder there is the user's choice, and whether the
    // path stays in it is decided below.
    if (root !== undefined && (allowed === undefined || automountRoot(allowed, allowed, platform) !== root)) {
      return refused(
        `"${input}" is under ${root}, where this system mounts other computers, and this server does not open ` +
          'paths there. Use a path on this computer.'
      );
    }
  }
  const badName = platform === 'win32' ? windowsNameProblem(input) : posixNameProblem(input);
  if (badName !== undefined) return refused(`"${input}" was not used: ${badName}`);
  if (allowed === undefined) return resolve(input);
  const abs = resolve(allowed, input);
  if (!inFilesFolder(allowed, abs)) return outside();
  const broken = linkToNothing(abs);
  if (broken !== undefined) {
    return refused(`"${input}" was not used: ${broken} is a link to something that is not there. Use another path.`);
  }
  return abs;
}

/** What is at `path`; undefined when nothing is there, or it cannot be looked at. */
function look(path: string): Promise<Stats | undefined> {
  return stat(path).catch(() => undefined);
}

/**
 * Whether this process may write to something that exists. The system answers from the file's
 * permissions; on Windows it sees only the read-only flag of a file, so a folder protected in
 * another way still passes.
 */
function writable(path: string): Promise<boolean> {
  return access(path, constants.W_OK).then(
    () => true,
    () => false
  );
}

/**
 * Whether a sticky folder (such as /tmp) keeps this user from replacing a file in it: there
 * only the owner of the file or of the folder, or the administrator, may put another file
 * under its name.
 *
 * @param folder - The folder the file is in
 * @param file - The file to replace
 * @param uid - The user this process runs as; -1 on Windows, which has no such folders
 */
export function stickyFolderKeeps(folder: Pick<Stats, 'mode' | 'uid'>, file: Pick<Stats, 'uid'>, uid: number): boolean {
  if (uid <= 0 || (folder.mode & 0o1000) === 0) return false;
  return file.uid !== uid && folder.uid !== uid;
}

/**
 * {@link resolveLocalPath} for a file to write, checked as far as can be seen without writing.
 *
 * A file that exists is refused unless `overwrite` is set, so a path the model got wrong, or
 * was led to, replaces nothing. A path that plainly cannot be written is refused too: a folder
 * or a link in the file's place, a read-only file, a file to replace whose folder is not writable
 * (the replacement is a new file there, see {@link writeLocalFile}) or keeps it for another
 * user, a new file whose nearest existing folder is a file, is not writable or is a link to
 * something that is not there, a path the system will not look at (a name too long, a loop of
 * links, a character no path may hold), and one that has come to lead out of the files folder
 * ({@link writeTargetAt}). The caller runs this before it asks the portal for
 * anything, so an API key is not created only to find that it cannot be saved. A write can
 * still fail later (a full disk, a folder protected in a way the system does not report); the
 * caller reports that as before.
 *
 * @param input - The path as the tool received it
 * @param overwrite - Allow replacing a file that exists
 * @returns Where and how to write, or a `validation` error for the model
 */
export async function resolveWritePath(input: string, overwrite = false): Promise<WriteTarget | ErrorResponse> {
  const abs = resolveLocalPath(input);
  if (isErrorResponse(abs)) return abs;
  return writeTargetAt(abs, overwrite);
}

/**
 * The second half of {@link resolveWritePath}, for a path {@link resolveLocalPath} has already
 * accepted, or a file in a folder it accepted: whether a file can be written there. A resolved
 * path is not put through the rules for a tool's input again: they are about how a path was
 * written, and a resolved one may read as a network path where the input did not.
 *
 * Where the path leads is looked at again, though: the path was accepted some time before (for
 * a map, before its catalog was read), and a link on the way may lead elsewhere now. So when a
 * files folder is set, the place is judged once more after every other look ({@link keptInside}).
 *
 * @param abs - The absolute path
 * @param overwrite - Allow replacing a file that exists
 * @param allowed - The one folder paths must stay in (MAGICLANE_FILES_DIR); undefined for none
 * @returns Where and how to write, or a `validation` error for the model
 */
export async function writeTargetAt(
  abs: string,
  overwrite = false,
  allowed: string | undefined = filesDir()
): Promise<WriteTarget | ErrorResponse> {
  // The names a map download keeps its unfinished file and that file's description under. A
  // file written there by anything else, with `overwrite`, would be continued as a map.
  if (/\.part(\.json)?$/i.test(abs)) {
    return refused(
      `${abs} has the name of an unfinished map download (.part or .part.json), which only download_offline_map ` +
        'writes. Use another name.'
    );
  }
  // lstat: a link is seen as a link, so nothing is written through one to another place.
  let there: Stats | undefined;
  try {
    there = await lstat(abs);
  } catch (err) {
    // A path the system refuses to look at could not be written either.
    if (!notThere(err)) return refused(`${abs} cannot be written: the system refuses the path (${errorKind(err)}).`);
  }
  if (there) {
    if (!there.isFile()) return refused(`${abs} is not a file, so nothing can be written to it. Use a file path.`);
    if (!overwrite) {
      return refused(
        `${abs} already exists and was not replaced. Use another path, or send overwrite: true if the user wants ` +
          'that file replaced.'
      );
    }
    if (!(await writable(abs))) return refused(`${abs} cannot be replaced: it is read-only.`);
    // The replacement is a new file in the same folder, renamed over this one.
    const folder = dirname(abs);
    if (!(await writable(folder))) {
      return refused(`${abs} cannot be replaced: ${folder} is not a folder this server can write to.`);
    }
    const folderStats = await look(folder);
    // The process's own number: asking the system for the user's name and home too would
    // fail for a user it has no entry for, as in a container started with another user id.
    if (folderStats && stickyFolderKeeps(folderStats, there, process.getuid?.() ?? -1)) {
      return refused(`${abs} cannot be replaced: it belongs to another user, and ${folder} keeps it for its owner.`);
    }
    // A file on another device than its folder is mounted there by itself (a single file given
    // to a container, for example), and nothing can be renamed over a mount.
    if (folderStats && folderStats.dev !== there.dev) {
      return refused(
        `${abs} cannot be replaced: it is mounted on its own, and a new file cannot take its place. ` +
          'Use a path in a folder that is mounted as a whole.'
      );
    }
    return keptInside({ abs, flag: 'w' }, allowed);
  }

  // A new file: it and any folders in between are created under the nearest folder that exists.
  // Each part is looked at with lstat: a link to something that is not there would otherwise
  // pass for a folder still to be made, and the write would then fail, or go wherever the link
  // leads once something is there.
  let above = dirname(abs);
  let found: Stats | undefined;
  for (;;) {
    try {
      found = await lstat(above);
      break;
    } catch (err) {
      if (!notThere(err)) return systemRefuses(abs, above, err);
    }
    // At the root, nothing above it exists, as on a drive that is not there.
    if (dirname(above) === above) break;
    above = dirname(above);
  }
  if (found?.isSymbolicLink()) {
    try {
      found = await stat(above);
    } catch (err) {
      if (!notThere(err)) return systemRefuses(abs, above, err);
      return refused(`${abs} cannot be created: ${above} is a link to something that is not there.`);
    }
  }
  if (!found?.isDirectory() || !(await writable(above))) {
    return refused(`${abs} cannot be created: ${above} is not a folder this server can write to.`);
  }
  return keptInside({ abs, flag: overwrite ? 'w' : 'wx' }, allowed);
}

/**
 * `target` when its path leads inside the files folder now, otherwise a refusal. Judged at once
 * after the last look at the path, with nothing awaited in between: since the path was accepted,
 * another program may have put a link on the way, or changed one, that leads out of the folder.
 *
 * @param target - What {@link writeTargetAt} found
 * @param allowed - The one folder paths must stay in (MAGICLANE_FILES_DIR); undefined for none
 */
function keptInside(target: WriteTarget, allowed: string | undefined): WriteTarget | ErrorResponse {
  if (allowed === undefined || inFilesFolder(allowed, target.abs)) return target;
  return refused(
    `${target.abs} now leads out of ${allowed} through a link on the way, and this server's file tools may use ` +
      `only that folder (${FILES_DIR_ENV}). Use another path.`
  );
}
