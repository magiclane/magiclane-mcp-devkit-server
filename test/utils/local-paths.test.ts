/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { existsSync, lstatSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep, win32 } from 'node:path';
import {
  filesDir,
  filesDirProblem,
  insideFolder,
  resolveLocalPath,
  resolveWritePath,
  sameFileKey,
  settingsFolders,
  stickyFolderKeeps,
  styleDownloadPathProblem,
  writeLocalFile,
  writeTargetAt,
} from '../../src/utils/local-paths.js';
import { isErrorResponse } from '../../src/types/index.js';
import { asLocalShare, asWindows } from '../fixtures/platform.js';

// What the system answers about permissions differs between systems and users (an
// administrator may write anywhere), so those answers are scripted; everything else is real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  // link and writeFile are scripted only where a test makes a write fail partway, or stands
  // for a file system without hard links; lstat where the system refuses to look at a folder,
  // and open where another program swaps a file in.
  return {
    ...real,
    access: vi.fn(real.access),
    stat: vi.fn(real.stat),
    lstat: vi.fn(real.lstat),
    link: vi.fn(real.link),
    open: vi.fn(real.open),
    rm: vi.fn(real.rm),
    writeFile: vi.fn(real.writeFile),
  };
});

/**
 * Runs `work` as if the process had this user number, or none at all, as on Windows. The number
 * decides who may replace a file in a sticky folder.
 */
async function withUid<T>(uid: number | undefined, work: () => Promise<T>): Promise<T> {
  const real = process.getuid;
  process.getuid = uid === undefined ? undefined : () => uid;
  try {
    return await work();
  } finally {
    process.getuid = real;
  }
}

// A drive that is not there (Windows) has no root to walk up to; scripted, as no such path exists here.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return { ...real, existsSync: vi.fn(real.existsSync), lstatSync: vi.fn(real.lstatSync) };
});

const denied = (): Error => Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
const missing = (): Error => Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
const tooLarge = (): Error => Object.assign(new Error('EFBIG: file too large, write'), { code: 'EFBIG' });

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'devkit-paths-'));
});

/** The error text of a refusal; fails the test when the path was accepted. */
function refusal(result: unknown): string {
  if (!isErrorResponse(result)) throw new Error(`expected a refusal, got ${JSON.stringify(result)}`);
  expect(result.code).toBe('validation');
  expect(result.status_code).toBe(400);
  return result.error;
}

describe('resolveLocalPath', () => {
  it('accepts any local path, absolute or relative to the working directory', () => {
    expect(resolveLocalPath(join(dir, 'night.json'))).toBe(join(dir, 'night.json'));
    expect(resolveLocalPath('styles/night.json')).toBe(resolve('styles/night.json'));
    expect(resolveLocalPath(join(dir, '.hidden', 'x.json'))).toBe(join(dir, '.hidden', 'x.json'));
  });

  it('on Windows refuses network and device paths without touching them', () => {
    for (const path of [
      '\\\\server\\share\\style.json',
      '//server/share/style.json',
      '\\\\?\\C:\\style.json',
      '\\\\.\\pipe\\x',
    ]) {
      expect(refusal(resolveLocalPath(path, 'win32'))).toBe(
        `"${path}" is a network or device path, which this server does not open. Use a path on this computer.`
      );
    }
  });

  it('on Windows opens a network path only inside a files folder that is one, judged without opening it', () => {
    // A Documents folder kept on a file server, set as the files folder by the user.
    const share = '\\\\fileserver\\home\\u\\Documents';
    const outside = (path: string, allowed: string) =>
      `"${path}" is outside ${allowed}, the only folder this server's file tools may use (MAGICLANE_FILES_DIR). ` +
      'Use a path inside it; a relative path is taken from that folder.';
    // Another machine, a way out of the folder, and a folder whose name only starts the same:
    // each is refused from its text alone, before anything is opened.
    for (const path of [
      '\\\\other\\share\\night.json',
      '//other/share/night.json',
      '\\\\fileserver\\home\\u\\Documents\\..\\..\\v\\night.json',
      '\\\\fileserver\\home\\u\\Documents-old\\night.json',
      '\\\\?\\C:\\night.json',
    ]) {
      expect(refusal(resolveLocalPath(path, 'win32', share)), path).toBe(outside(path, share));
    }
    // With a files folder on this computer, a network path stays what it was.
    expect(refusal(resolveLocalPath('\\\\fileserver\\home\\u\\x.json', 'win32', 'C:\\files'))).toContain(
      'is a network or device path'
    );
  });

  it('on Windows takes a path into a files folder on a share, also when it comes back resolved', (context) => {
    // A share of this computer, so that the test reaches no other machine.
    const share = asLocalShare(dir);
    if (share === undefined) return context.skip();
    const written = `${share}${sep}maps${sep}nl.cmap`;
    const first = resolveLocalPath(written, 'win32', share);
    expect(first).toBe(resolve(share, written));
    // A tool that works out a file's place hands the resolved path on, which reads as a network path.
    expect(resolveLocalPath(first as string, 'win32', share)).toBe(first);
    expect(resolveLocalPath(join('maps', 'nl.cmap'), 'win32', share)).toBe(first);
  });

  it('elsewhere takes two leading slashes as the local path they are', () => {
    expect(typeof resolveLocalPath('//home/user/night.json', 'linux')).toBe('string');
    expect(typeof resolveLocalPath('\\\\odd-name.json', 'darwin')).toBe('string');
  });

  it('elsewhere refuses a path under a folder where the system mounts other computers, without touching it', () => {
    const said = (path: string, root: string): string =>
      `"${path}" is under ${root}, where this system mounts other computers, and this server does not open ` +
      'paths there. Use a path on this computer.';
    for (const platform of ['darwin', 'linux'] as const) {
      for (const path of ['/net/host.example/export/k.txt', '/net', '/tmp/../net/host/k.txt', '/net//host/k.txt']) {
        expect(refusal(resolveLocalPath(path, platform)), path).toBe(said(path, '/net'));
        // A files folder elsewhere does not open it, and the path is not looked up to say so.
        expect(refusal(resolveLocalPath(path, platform, '/home/u/files')), path).toBe(said(path, '/net'));
      }
      // A relative path that climbs out of the files folder into it.
      expect(refusal(resolveLocalPath('../../../net/host/k.txt', platform, '/home/u/files'))).toBe(
        said('../../../net/host/k.txt', '/net')
      );
      // A name that only starts the same is a folder like any other.
      expect(typeof resolveLocalPath('/network-drives/k.txt', platform)).toBe('string');
      expect(typeof resolveLocalPath('/netdata/k.txt', platform)).toBe('string');
    }
    // macOS mounts servers under /Network too, and compares names whatever their case.
    for (const [path, root] of [
      ['/Network/Servers/host/k.txt', '/network'],
      ['/NET/host/k.txt', '/net'],
      ['/network', '/network'],
    ]) {
      expect(refusal(resolveLocalPath(path, 'darwin')), path).toBe(said(path, root));
    }
    // Linux has no such folder, and its names differ by case.
    expect(typeof resolveLocalPath('/Network/Servers/host/k.txt', 'linux')).toBe('string');
    expect(typeof resolveLocalPath('/NET/host/k.txt', 'linux')).toBe('string');
    // On Windows neither is a path to another machine.
    expect(typeof resolveLocalPath('C:\\net\\host\\k.txt', 'win32')).toBe('string');
  });

  it('elsewhere a files folder under such a folder is the choice of the user, and no other one opens it', () => {
    const said = (path: string): string =>
      `"${path}" is under /net, where this system mounts other computers, and this server does not open ` +
      'paths there. Use a path on this computer.';
    // Not refused as a path to another computer: the checks that follow judge whether it stays inside.
    for (const path of ['/net/fileserver/home/u/k.txt', 'keys/k.txt']) {
      const result = resolveLocalPath(path, 'linux', '/net/fileserver/home/u');
      expect(isErrorResponse(result) ? result.error : '', path).not.toContain('mounts other computers');
    }
    // A files folder under /Network does not open /net.
    expect(refusal(resolveLocalPath('/net/other/k.txt', 'darwin', '/Network/Servers/a'))).toBe(
      said('/net/other/k.txt')
    );
  });

  it('elsewhere refuses a name longer than 255 bytes, which under a new folder would be reported as missing', () => {
    const said = (path: string): string =>
      `"${path}" was not used: a file or folder name in it is longer than 255 bytes, the most this system ` +
      'allows. Use a shorter name.';
    const long = 'k'.repeat(252) + '.key';
    // 86 characters of 3 bytes each: 258 bytes, though only 86 characters.
    const wide = '\u20ac'.repeat(86);
    for (const platform of ['darwin', 'linux'] as const) {
      for (const path of [`/tmp/new-folder/${long}`, `new-folder/${long}`, `${long}/ci.key`, `/tmp/new/${wide}`]) {
        expect(refusal(resolveLocalPath(path, platform)), path.slice(0, 24)).toBe(said(path));
      }
      // 255 bytes is the longest name, and there a backslash is part of a name, not a separator.
      expect(typeof resolveLocalPath(`/tmp/new-folder/${'k'.repeat(255)}`, platform)).toBe('string');
      expect(typeof resolveLocalPath(`/tmp/${'\u20ac'.repeat(85)}`, platform)).toBe('string');
      expect(refusal(resolveLocalPath(`/tmp/${'a'.repeat(200)}\\${'b'.repeat(200)}`, platform))).toContain(
        'longer than 255 bytes'
      );
    }
    // On Windows that last path is two names of 200 characters.
    expect(typeof resolveLocalPath(`C:\\tmp\\${'a'.repeat(200)}\\${'b'.repeat(200)}`, 'win32')).toBe('string');
  });

  it('on Windows refuses a name Windows cannot use, which it would report as missing', () => {
    const long = 'k'.repeat(256) + '.key';
    for (const path of [`C:\\keys\\${long}`, join(long, 'ci.key'), `C:${long}`]) {
      for (const allowed of [undefined, dir]) {
        expect(refusal(resolveLocalPath(path, 'win32', allowed)), path.slice(0, 20)).toBe(
          `"${path}" was not used: a file or folder name in it is longer than 255 characters, the most Windows ` +
            'allows. Use a shorter name.'
        );
      }
    }
    for (const path of [
      'C:\\keys\\ci<1>.key',
      'keys/a>b.key',
      'a"b.json',
      'x|y.json',
      'what?.json',
      'C:\\*\\x',
      'a\x01b',
    ]) {
      expect(refusal(resolveLocalPath(path, 'win32', undefined)), path).toBe(
        `"${path}" was not used: Windows allows none of < > " | ? * or a control character in a file or folder ` +
          'name. Use another name.'
      );
    }
    // The longest name Windows takes, and the way a path starts, which is not a name.
    expect(resolveLocalPath(`C:\\keys\\${'k'.repeat(251)}.key`, 'win32', undefined)).toBe(
      resolve(`C:\\keys\\${'k'.repeat(251)}.key`)
    );
    expect(resolveLocalPath('C:relative.json', 'win32', undefined)).toBe(resolve('C:relative.json'));
    // Elsewhere these are names like any other; a name of that length is too long there too, in bytes.
    for (const path of ['ci<1>.key', 'what?.json']) {
      expect(resolveLocalPath(path, 'linux', undefined)).toBe(resolve(path));
    }
  });

  it('refuses a path that starts with ~ as a home folder, on every system, with and without a files folder', () => {
    const home = '~ does not stand for a home folder here.';
    // ~user is the home folder of that user to a shell; spaces before it are no other path.
    for (const path of ['~', '~/', '~/keys/fleet.txt', '~\\keys\\fleet.txt', '~root/keys.txt', ' ~/x.json', '  ~']) {
      for (const platform of ['linux', 'darwin', 'win32'] as const) {
        expect(refusal(resolveLocalPath(path, platform, undefined)), `${path} ${platform}`).toBe(
          `"${path}" was not used: ${home} Give an absolute path, or one relative to the server's working ` +
            `directory, ${process.cwd()}.`
        );
        expect(refusal(resolveLocalPath(path, platform, dir)), `${path} ${platform}`).toBe(
          `"${path}" was not used: ${home} Give a path inside ${dir}; a relative path is taken from that folder.`
        );
      }
    }
    // A file name that merely starts with ~, or a folder named ~ further in, is a path like any other.
    for (const path of [
      '~backup.json',
      join('a', '~', 'b.json'),
      join('a', '~name', 'b.json'),
      `.${sep}~${sep}b.json`,
    ]) {
      expect(resolveLocalPath(path, process.platform, undefined), path).toBe(resolve(path));
      expect(resolveLocalPath(path, process.platform, dir), path).toBe(join(dir, path));
    }
  });
});

describe('sameFileKey', () => {
  it('gives one key to every way of naming a file, by case only where the file system ignores it', () => {
    const file = join(dir, 'Maps', 'NL.cmap');
    // Windows and macOS: another case is the same file. Elsewhere it is another file.
    for (const platform of ['win32', 'darwin'] as const) {
      expect(sameFileKey(file, platform)).toBe(sameFileKey(join(dir, 'maps', 'nl.CMAP'), platform));
    }
    expect(sameFileKey(file, 'linux')).not.toBe(sameFileKey(join(dir, 'maps', 'nl.cmap'), 'linux'));
    // The real location: a folder reached by another name is the folder it leads to.
    const real = (path: string): string => (path === dir ? join(dir, 'elsewhere') : path);
    expect(sameFileKey(file, 'linux', real)).toBe(join(dir, 'elsewhere', 'Maps', 'NL.cmap'));
    // A location that cannot be found leaves the path as it is, and stops nothing.
    const failing = (): string => {
      throw Object.assign(new Error('no permission'), { code: 'EACCES' });
    };
    expect(sameFileKey(file, 'linux', failing)).toBe(file);
    expect(sameFileKey(file, 'win32', failing)).toBe(file.toLowerCase());
  });
});

describe('resolveWritePath', () => {
  it('lets a new file be created, in a way that never replaces one', async () => {
    const path = join(dir, 'out', 'deeper', 'new.json');
    expect(await resolveWritePath(path)).toEqual({ abs: path, flag: 'wx' });
    expect(await resolveWritePath(path, true)).toEqual({ abs: path, flag: 'w' });
  });

  it('refuses a file that exists unless overwrite is set', async () => {
    const path = join(dir, 'existing.json');
    await writeFile(path, '{}');
    const error = refusal(await resolveWritePath(path));
    expect(error).toContain('already exists and was not replaced');
    expect(error).toContain('overwrite: true');
    expect(await resolveWritePath(path, true)).toEqual({ abs: path, flag: 'w' });
  });

  it('refuses a network path whatever overwrite says', async () => {
    const result = await asWindows(() => resolveWritePath('\\\\server\\share\\k.txt', true));
    expect(refusal(result)).toContain('network or device path');
  });

  it('refuses a path from a home folder by ~, and makes no folder named ~', async () => {
    expect(refusal(await resolveWritePath('~/keys/fleet.txt', true))).toContain('~ does not stand for a home folder');
    expect(existsSync(resolve('~'))).toBe(false);
  });

  it('refuses a folder in the place of the file, with or without overwrite', async () => {
    expect(refusal(await resolveWritePath(dir))).toBe(
      `${dir} is not a file, so nothing can be written to it. Use a file path.`
    );
    expect(refusal(await resolveWritePath(dir, true))).toContain('is not a file');
  });

  it('refuses a new file under something that is not a folder', async () => {
    const file = join(dir, 'notes.txt');
    await writeFile(file, 'my notes');
    const path = join(file, 'sub', 'key.txt');
    expect(refusal(await resolveWritePath(path))).toBe(
      `${path} cannot be created: ${file} is not a folder this server can write to.`
    );
  });

  it('refuses what the system says it may not write', async () => {
    const readOnly = join(dir, 'read-only.json');
    await writeFile(readOnly, '{}');
    vi.mocked(access).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(readOnly, true))).toBe(`${readOnly} cannot be replaced: it is read-only.`);

    const path = join(dir, 'new-here.json');
    vi.mocked(access).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(path))).toBe(
      `${path} cannot be created: ${dir} is not a folder this server can write to.`
    );
  });

  it('refuses to replace a file whose folder cannot take the new file, before anything is asked', async () => {
    const path = join(dir, 'in-closed-folder.json');
    await writeFile(path, '{}');
    // The file itself is writable; its folder is not.
    vi.mocked(access).mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(path, true))).toBe(
      `${path} cannot be replaced: ${dir} is not a folder this server can write to.`
    );
  });

  it('refuses to replace a file of another user in a sticky folder', async () => {
    const path = join(dir, 'theirs.json');
    await writeFile(path, '{}');
    const sticky = { mode: 0o41777, uid: 0, dev: (await stat(dir)).dev } as Stats;
    vi.mocked(stat).mockResolvedValueOnce(sticky);
    expect(refusal(await withUid(424242, () => resolveWritePath(path, true)))).toBe(
      `${path} cannot be replaced: it belongs to another user, and ${dir} keeps it for its owner.`
    );

    // A system with no user numbers has no such folders: the write is left to itself.
    vi.mocked(stat).mockResolvedValueOnce(sticky);
    expect(await withUid(undefined, () => resolveWritePath(path, true))).toEqual({ abs: path, flag: 'w' });

    // A folder that cannot be looked at is left to the write itself.
    vi.mocked(stat).mockRejectedValueOnce(denied());
    expect(await resolveWritePath(path, true)).toEqual({ abs: path, flag: 'w' });
  });

  it('refuses to replace a file that is mounted on its own, which nothing can be renamed over', async () => {
    const path = join(dir, 'mounted.txt');
    await writeFile(path, 'old key');
    const real = await stat(dir);
    // The file is on another device than its folder, as a single file given to a container is.
    vi.mocked(stat).mockResolvedValueOnce({ mode: real.mode, uid: real.uid, dev: real.dev + 1 } as Stats);
    expect(refusal(await resolveWritePath(path, true))).toBe(
      `${path} cannot be replaced: it is mounted on its own, and a new file cannot take its place. ` +
        'Use a path in a folder that is mounted as a whole.'
    );
    expect(await resolveWritePath(path, true)).toEqual({ abs: path, flag: 'w' });
  });

  it('knows when a sticky folder keeps a file', () => {
    const sticky = { mode: 0o41777, uid: 0 };
    expect(stickyFolderKeeps(sticky, { uid: 1001 }, 1000)).toBe(true);
    // The file's owner, the folder's owner and the administrator may replace it.
    expect(stickyFolderKeeps(sticky, { uid: 1000 }, 1000)).toBe(false);
    expect(stickyFolderKeeps({ mode: 0o41777, uid: 1000 }, { uid: 1001 }, 1000)).toBe(false);
    expect(stickyFolderKeeps(sticky, { uid: 1001 }, 0)).toBe(false);
    // Windows has no user number, and an ordinary folder keeps nothing.
    expect(stickyFolderKeeps(sticky, { uid: 0 }, -1)).toBe(false);
    expect(stickyFolderKeeps({ mode: 0o40777, uid: 0 }, { uid: 1001 }, 1000)).toBe(false);
  });

  it('refuses a new file when nothing above it exists, such as a drive that is not there', async () => {
    vi.mocked(lstat).mockRejectedValue(missing());
    try {
      expect(refusal(await resolveWritePath(join(dir, 'a', 'b.json')))).toMatch(
        /cannot be created: .* is not a folder this server can write to\.$/
      );
    } finally {
      vi.mocked(lstat).mockReset();
    }
    expect(await resolveWritePath(join(dir, 'a', 'b.json'))).toEqual({ abs: join(dir, 'a', 'b.json'), flag: 'wx' });
  });

  it('refuses a new file under a link to something that is not there, and takes one under a folder link', async () => {
    // A junction: the one kind of folder link Windows lets any user make; elsewhere the type is ignored.
    const gone = join(dir, 'unmounted');
    await symlink(join(dir, 'drive-not-there'), gone, 'junction');
    for (const path of [join(gone, 'ci.key'), join(gone, 'deeper', 'ci.key')]) {
      expect(refusal(await resolveWritePath(path)), path).toBe(
        `${path} cannot be created: ${gone} is a link to something that is not there.`
      );
      expect(refusal(await resolveWritePath(path, true)), path).toContain('is a link to something that is not there');
    }
    expect(existsSync(join(dir, 'drive-not-there'))).toBe(false);

    const folder = join(dir, 'real-folder');
    await mkdir(folder);
    const linked = join(dir, 'linked-folder');
    await symlink(folder, linked, 'junction');
    expect(await resolveWritePath(join(linked, 'sub', 'ci.key'))).toEqual({
      abs: join(linked, 'sub', 'ci.key'),
      flag: 'wx',
    });
  });

  it('refuses a path the system will not look at, before anything is asked', async () => {
    // A character no path may hold. Off Windows the system refuses it; on Windows the name check
    // refuses it first, with its own words.
    const nul = join(dir, 'ci\0.key');
    if (process.platform !== 'win32') {
      expect(refusal(await resolveWritePath(nul))).toBe(
        `${nul} cannot be written: the system refuses the path (TypeError, ERR_INVALID_ARG_VALUE).`
      );
    }
    expect(refusal(await asWindows(() => resolveWritePath(nul)))).toContain(
      'Windows allows none of < > " | ? * or a control character'
    );
    // A file the system will not look at, on every platform: the cases above reach the system
    // only off Windows.
    const closed = join(dir, 'closed.key');
    vi.mocked(lstat).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(closed))).toBe(
      `${closed} cannot be written: the system refuses the path (Error, EACCES).`
    );
    // A folder that cannot be looked at, on the way to a new file.
    const path = join(dir, 'closed', 'ci.key');
    vi.mocked(lstat).mockRejectedValueOnce(missing()).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(path))).toBe(
      `${path} cannot be created: the system refuses ${join(dir, 'closed')} (Error, EACCES).`
    );
    // A link to a folder that cannot be looked at.
    const link = join(dir, 'link-to-closed');
    await symlink(dir, link, 'junction');
    vi.mocked(stat).mockRejectedValueOnce(denied());
    expect(refusal(await resolveWritePath(join(link, 'ci.key')))).toBe(
      `${join(link, 'ci.key')} cannot be created: the system refuses ${link} (Error, EACCES).`
    );
  });

  it('refuses a name longer than the system allows and a loop of links', async (context) => {
    // Windows reports neither as such, and makes no link of this kind without an administrator.
    if (process.platform === 'win32') return context.skip();
    // The name is refused from the text, before the system is asked.
    const long = join(dir, 'k'.repeat(300) + '.key');
    expect(refusal(await resolveWritePath(long))).toBe(
      `"${long}" was not used: a file or folder name in it is longer than 255 bytes, the most this system ` +
        'allows. Use a shorter name.'
    );
    await symlink(join(dir, 'loop-b'), join(dir, 'loop-a'));
    await symlink(join(dir, 'loop-a'), join(dir, 'loop-b'));
    const looped = join(dir, 'loop-a', 'ci.key');
    expect(refusal(await resolveWritePath(looped))).toBe(
      `${looped} cannot be written: the system refuses the path (Error, ELOOP).`
    );
  });
});

describe('writeLocalFile', () => {
  it('creates a new file and its folders, and never replaces one with wx', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const abs = join(dir, 'a', 'b', 'style.json');
    await writeLocalFile({ abs, flag: 'wx' }, '{}');
    expect(await readFile(abs, 'utf-8')).toBe('{}');
    await expect(writeLocalFile({ abs, flag: 'wx' }, 'other')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(abs, 'utf-8')).toBe('{}');
    // Nothing is left beside it, after the write or after the refusal.
    expect(await readdir(join(dir, 'a', 'b'))).toEqual(['style.json']);
  });

  it('leaves nothing under the name of a new file when the write fails partway, so the next try works', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const abs = join(dir, 'night.style');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    // A size limit: half of the data is written, then the system refuses the rest.
    vi.mocked(writeFile).mockImplementationOnce(async (path, data) => {
      await real.writeFile(path as string, String(data).slice(0, 4), { flag: 'wx' });
      throw tooLarge();
    });
    await expect(writeLocalFile({ abs, flag: 'wx' }, '12345678')).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readdir(dir)).toEqual([]);

    // The name is still free: the same call, without overwrite, now writes the file.
    expect(await resolveWritePath(abs)).toEqual({ abs, flag: 'wx' });
    await writeLocalFile({ abs, flag: 'wx' }, '12345678');
    expect(await readFile(abs, 'utf-8')).toBe('12345678');
    expect(await readdir(dir)).toEqual(['night.style']);
  });

  it('keeps the error of the write when the temporary file cannot be removed, and empties that file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const abs = join(dir, 'key.txt');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const busy = (): Error => Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' });
    const partly = async (path: unknown, data: unknown): Promise<void> => {
      await real.writeFile(path as string, String(data).slice(0, 4), { flag: 'wx' });
      throw tooLarge();
    };

    // The write fails, then the removal fails: the first error is the one reported, with its
    // code, and the file that stays no longer holds what was written to it.
    vi.mocked(writeFile).mockImplementationOnce(partly);
    vi.mocked(rm).mockRejectedValueOnce(busy());
    const failure = await writeLocalFile({ abs, flag: 'wx' }, 'secret-key', 0o600).then(
      () => undefined,
      (err: Error & { code?: string }) => err
    );
    const [left] = await readdir(dir);
    expect(await readdir(dir)).toHaveLength(1);
    expect(failure?.code).toBe('EFBIG');
    expect(failure?.message).toBe(
      `EFBIG: file too large, write; the temporary file ${join(dir, left!)} could not be removed, and was ` +
        'emptied instead'
    );
    expect(failure?.message).not.toContain('EBUSY');
    expect(await readFile(join(dir, left!), 'utf-8')).toBe('');

    // When it cannot be emptied either, the error says that it may hold the data.
    const other = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    vi.mocked(writeFile).mockImplementationOnce(partly);
    vi.mocked(rm).mockRejectedValueOnce(busy());
    vi.mocked(open).mockRejectedValueOnce(busy());
    const worse = await writeLocalFile({ abs: join(other, 'key.txt'), flag: 'w' }, 'secret-key', 0o600).then(
      () => undefined,
      (err: Error & { code?: string }) => err
    );
    const [stays] = await readdir(other);
    expect(worse?.code).toBe('EFBIG');
    expect(worse?.message).toBe(
      `EFBIG: file too large, write; the temporary file ${join(other, stays!)} could not be removed and may hold ` +
        'the data: delete it'
    );
  });

  it('empties no other file put in the place of the temporary file, by a link or a second name', async (context) => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const victim = join(dir, 'authorized_keys');
    await writeFile(victim, 'keep me');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const busy = (): Error => Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' });
    // A write that fails partway; when its temporary file is to be removed, `swap` puts something
    // else under the name, and the removal fails, as when another account owns the folder.
    const failing = async (name: string, swap: (temp: string) => Promise<void>): Promise<string> => {
      vi.mocked(writeFile).mockImplementationOnce(async (path, data) => {
        await real.writeFile(path as string, String(data).slice(0, 4), { flag: 'wx' });
        throw tooLarge();
      });
      vi.mocked(rm).mockImplementationOnce(async (path) => {
        await swap(path as string);
        throw busy();
      });
      const failure = await writeLocalFile({ abs: join(dir, name), flag: 'wx' }, 'secret-key', 0o600).then(
        () => undefined,
        (err: Error) => err
      );
      expect(failure?.message, name).toMatch(/could not be removed and may hold the data: delete it$/);
      return readFile(victim, 'utf-8');
    };
    const insteadOf = async (temp: string, put: (temp: string) => Promise<void>): Promise<void> => {
      await real.rm(temp);
      await put(temp);
    };

    // A second name of another file.
    expect(await failing('a.key', (temp) => insteadOf(temp, (at) => real.link(victim, at)))).toBe('keep me');
    // The same, put there between the look at the file and its opening.
    vi.mocked(open).mockImplementationOnce(async (path, flags) => {
      await insteadOf(path as string, (at) => real.link(victim, at));
      return real.open(path as string, flags);
    });
    expect(await failing('b.key', async () => undefined)).toBe('keep me');
    // A link to another file (Windows makes none without an administrator).
    if (process.platform === 'win32') return context.skip();
    expect(await failing('c.key', (temp) => insteadOf(temp, (at) => real.symlink(victim, at)))).toBe('keep me');
  });

  it('after a write that worked, names a temporary file it could not remove, and leaves it as it is', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const abs = join(dir, 'key.txt');
    expect(await writeLocalFile({ abs, flag: 'wx' }, 'first')).toBeUndefined();

    const next = join(dir, 'next.txt');
    vi.mocked(rm).mockRejectedValueOnce(denied());
    const left = await writeLocalFile({ abs: next, flag: 'wx' }, 'secret-key', 0o600);
    // It is a second name of the new file: emptying it would empty the file just written.
    expect(left).toMatch(/[\\/]\.tmp-[0-9a-f]{12}$/);
    expect(await readFile(next, 'utf-8')).toBe('secret-key');
    expect(await readFile(left!, 'utf-8')).toBe('secret-key');
    expect(open).not.toHaveBeenCalledWith(left, expect.anything());
  });

  it('on a file system without hard links, writes a new file straight to its name and removes what a failure leaves', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const abs = join(dir, 'night.style');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const noLinks = (): Error => Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' });

    // The write to the name fails partway: the temporary file is written first, then the target.
    vi.mocked(link).mockRejectedValueOnce(noLinks());
    vi.mocked(writeFile)
      .mockImplementationOnce(real.writeFile)
      .mockImplementationOnce(async (path, data) => {
        await real.writeFile(path as string, String(data).slice(0, 4), { flag: 'wx' });
        throw tooLarge();
      });
    await expect(writeLocalFile({ abs, flag: 'wx' }, '12345678')).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readdir(dir)).toEqual([]);

    vi.mocked(link).mockRejectedValueOnce(noLinks());
    await writeLocalFile({ abs, flag: 'wx' }, '12345678', 0o600);
    expect(await readFile(abs, 'utf-8')).toBe('12345678');

    // A file that appeared under the name is never replaced, and not removed either.
    vi.mocked(link).mockRejectedValueOnce(noLinks());
    await expect(writeLocalFile({ abs, flag: 'wx' }, 'other')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(abs, 'utf-8')).toBe('12345678');
    expect(await readdir(dir)).toEqual(['night.style']);
  });

  it('replaces a file by a new one, so a hard link to a file elsewhere is not written through', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    const outside = join(dir, 'outside.txt');
    await writeFile(outside, 'keep me');
    await mkdir(join(dir, 'files'));
    const abs = join(dir, 'files', 'key.txt');
    await link(outside, abs);
    await writeLocalFile({ abs, flag: 'w' }, 'new key\n', 0o600);
    expect(await readFile(abs, 'utf-8')).toBe('new key\n');
    expect(await readFile(outside, 'utf-8')).toBe('keep me');
    if (process.platform !== 'win32') expect((await stat(abs)).mode & 0o777).toBe(0o600);
    // Nothing is left beside it.
    expect(await readdir(join(dir, 'files'))).toEqual(['key.txt']);
  });

  it('replaces a file whose name is as long as the system allows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    // 255 bytes is the longest name; a temporary name built on it would be too long.
    const abs = join(dir, 'k'.repeat(251) + '.txt');
    await writeFile(abs, 'old key');
    await writeLocalFile({ abs, flag: 'w' }, 'new key', 0o600);
    expect(await readFile(abs, 'utf-8')).toBe('new key');
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('keeps what was there and leaves no temporary file when the replacement fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-write-'));
    // A folder in the file's place: the new file cannot be renamed over it.
    const abs = join(dir, 'taken');
    await mkdir(abs);
    await writeFile(join(abs, 'inside.txt'), 'x');
    await expect(writeLocalFile({ abs, flag: 'w' }, 'data')).rejects.toBeDefined();
    expect(await readdir(dir)).toEqual(['taken']);
    expect(await readdir(abs)).toEqual(['inside.txt']);
  });
});

describe('MAGICLANE_FILES_DIR: the one folder file tools may use', () => {
  let allowed: string;
  let outside: string;

  beforeAll(async () => {
    allowed = await mkdtemp(join(tmpdir(), 'devkit-allowed-'));
    outside = await mkdtemp(join(tmpdir(), 'devkit-outside-'));
    await mkdir(join(allowed, 'styles'));
    await writeFile(join(outside, 'profile'), 'keep me');
  });

  it('is unset by default, and read as an absolute path when set', () => {
    expect(filesDir({})).toBeUndefined();
    expect(filesDir({ MAGICLANE_FILES_DIR: '  ' })).toBeUndefined();
    expect(filesDir({ MAGICLANE_FILES_DIR: 'maps' })).toBe(resolve('maps'));
  });

  it('must name a folder that exists', async () => {
    expect(filesDirProblem({})).toBeUndefined();
    expect(filesDirProblem({ MAGICLANE_FILES_DIR: allowed })).toBeUndefined();
    expect(filesDirProblem({ MAGICLANE_FILES_DIR: join(allowed, 'nope') })).toMatch(
      /^MAGICLANE_FILES_DIR must name a folder that exists; ".*nope" does not exist\.$/
    );
    expect(filesDirProblem({ MAGICLANE_FILES_DIR: join(outside, 'profile') })).toMatch(/is not a folder\.$/);
    // A path that leads through a file names no folder either: some Node versions throw for it.
    expect(filesDirProblem({ MAGICLANE_FILES_DIR: join(outside, 'profile', 'under') })).toMatch(
      /^MAGICLANE_FILES_DIR must name a folder that exists; ".*under" does not exist\.$/
    );
  });

  it('takes a relative path from that folder, and accepts paths inside it', () => {
    const platform = process.platform;
    expect(resolveLocalPath('styles/night.json', platform, allowed)).toBe(join(allowed, 'styles', 'night.json'));
    expect(resolveLocalPath(join(allowed, 'new', 'deep', 'a.style'), platform, allowed)).toBe(
      join(allowed, 'new', 'deep', 'a.style')
    );
    expect(resolveLocalPath(allowed, platform, allowed)).toBe(allowed);
  });

  it('refuses a path that leaves the folder, absolute or by its segments', () => {
    const platform = process.platform;
    for (const path of [join(outside, 'profile'), '../escape.json', join(allowed, '..', 'x.json')]) {
      const text = refusal(resolveLocalPath(path, platform, allowed));
      expect(text, path).toContain(`is outside ${allowed}, the only folder this server's file tools may use`);
      expect(text).toContain('MAGICLANE_FILES_DIR');
    }
    // A folder whose name merely starts like the allowed one is another folder.
    refusal(resolveLocalPath(`${allowed}-other/a.json`, platform, allowed));
    // The folder above, named with or without a file in it.
    refusal(resolveLocalPath('..', platform, allowed));
    refusal(resolveLocalPath(join('sub', '..', '..', 'x.json'), platform, allowed));
  });

  it('accepts a name inside the folder that merely starts with two dots', () => {
    const platform = process.platform;
    for (const name of ['..notes.json', '...', '..hidden/style.json', join('sub', '..b.json'), '.env.json']) {
      expect(resolveLocalPath(name, platform, allowed), name).toBe(join(allowed, name));
    }
    // The folder itself is inside it too.
    expect(resolveLocalPath('.', platform, allowed)).toBe(allowed);
  });

  it('refuses a path that leaves the folder through a link, also for a file not yet there', async () => {
    // A junction: the one kind of folder link Windows lets any user make; elsewhere the type is ignored.
    await symlink(outside, join(allowed, 'way-out'), 'junction');
    const platform = process.platform;
    refusal(resolveLocalPath('way-out/profile', platform, allowed));
    refusal(resolveLocalPath('way-out/new/file.json', platform, allowed));
  });

  it('compares the paths as written when nothing of them exists, such as on a drive that is not there', () => {
    // Nothing of such a path can be looked at, by either way of looking.
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(lstatSync).mockImplementation(() => {
      throw missing();
    });
    try {
      expect(resolveLocalPath('a/b.json', process.platform, allowed)).toBe(join(allowed, 'a', 'b.json'));
      refusal(resolveLocalPath(join(outside, 'profile'), process.platform, allowed));
    } finally {
      vi.mocked(existsSync).mockRestore();
      vi.mocked(lstatSync).mockReset();
    }
  });

  it('refuses a path through a link to something that is not there, wherever it would lead once it is', async () => {
    // A junction: the one kind of folder link Windows lets any user make; elsewhere the type is ignored.
    const gone = join(allowed, 'usb');
    await symlink(join(outside, 'not-yet'), gone, 'junction');
    const platform = process.platform;
    for (const path of ['usb/ci.key', 'usb/deeper/night.json', join(gone, 'x.json')]) {
      expect(refusal(resolveLocalPath(path, platform, allowed)), path).toBe(
        `"${path}" was not used: ${gone} is a link to something that is not there. Use another path.`
      );
    }
    // A link to a folder that is there is taken, inside the folder.
    await symlink(join(allowed, 'styles'), join(allowed, 'shortcut'), 'junction');
    expect(resolveLocalPath('shortcut/night.json', platform, allowed)).toBe(join(allowed, 'shortcut', 'night.json'));
    // Without a files folder there is no folder to leave: a write through it is refused by writeTargetAt.
    expect(resolveLocalPath(join(gone, 'x.json'), platform, undefined)).toBe(join(gone, 'x.json'));
  });

  it('refuses a write through a link that has come to lead out of the folder since the path was taken', async (context) => {
    // A link that leads out of the folder once a folder it names is made: `stage` is made by a
    // later call, as a style saved to stage/x.json would make it. Windows makes no such link
    // without an administrator.
    if (process.platform === 'win32') return context.skip();
    const base = await mkdtemp(join(tmpdir(), 'devkit-race-'));
    const files = join(base, 'files');
    await mkdir(join(base, 'outside'), { recursive: true });
    await mkdir(files);
    await writeFile(join(base, 'outside', 'profile'), 'keep me');
    await symlink('stage/../../outside', join(files, 'maps'));
    try {
      // While it leads nowhere, the path is not taken at all.
      expect(refusal(resolveLocalPath('maps/nl.cmap', process.platform, files))).toContain(
        'is a link to something that is not there'
      );
      // Taken before `stage` was made, the path is judged again when the write is checked.
      await mkdir(join(files, 'stage'));
      const leads = (abs: string): string =>
        `${abs} now leads out of ${files} through a link on the way, and this server's file tools may use only ` +
        'that folder (MAGICLANE_FILES_DIR). Use another path.';
      const nl = join(files, 'maps', 'nl.cmap');
      expect(refusal(await writeTargetAt(nl, false, files))).toBe(leads(nl));
      const profile = join(files, 'maps', 'profile');
      expect(refusal(await writeTargetAt(profile, true, files))).toBe(leads(profile));
      expect(await readFile(join(base, 'outside', 'profile'), 'utf-8')).toBe('keep me');
      // Inside the folder, and with no files folder, the same checks take the path.
      expect(await writeTargetAt(join(files, 'stage', 'x.json'), false, files)).toEqual({
        abs: join(files, 'stage', 'x.json'),
        flag: 'wx',
      });
      expect(await writeTargetAt(nl, false, undefined)).toEqual({ abs: nl, flag: 'wx' });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('refuses a write through a link put on the way to another folder after the path was taken', async () => {
    const base = await mkdtemp(join(tmpdir(), 'devkit-swap-'));
    const files = join(base, 'files');
    await mkdir(join(base, 'outside'), { recursive: true });
    await mkdir(files);
    const nl = join(files, 'maps', 'nl.cmap');
    expect(resolveLocalPath('maps/nl.cmap', process.platform, files)).toBe(nl);
    // Another program puts a link (a junction, which Windows lets any user make) under the folder's name.
    await symlink(join(base, 'outside'), join(files, 'maps'), 'junction');
    try {
      expect(refusal(await writeTargetAt(nl, false, files))).toContain(`now leads out of ${files}`);
      expect(existsSync(join(base, 'outside', basename(nl)))).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('applies to writes: resolveWritePath reads the folder from the environment', async () => {
    const saved = process.env.MAGICLANE_FILES_DIR;
    process.env.MAGICLANE_FILES_DIR = allowed;
    try {
      refusal(await resolveWritePath(join(outside, 'profile'), true));
      expect(await resolveWritePath('styles/day.json')).toEqual({
        abs: join(allowed, 'styles', 'day.json'),
        flag: 'wx',
      });
    } finally {
      if (saved === undefined) delete process.env.MAGICLANE_FILES_DIR;
      else process.env.MAGICLANE_FILES_DIR = saved;
    }
  });
});

describe('insideFolder: the files folder compared exactly', () => {
  it('takes no sibling for the folder on Windows, which relative compares in lower case', () => {
    const folder = 'C:\\src\\Maps';
    // What the check used to read: a sibling that differs only in case, or by the Kelvin sign, was inside.
    expect(win32.relative(folder, 'C:\\src\\maps\\x.json')).toBe('x.json');
    expect(win32.relative('C:\\Users\\me\\Desktop', 'C:\\Users\\me\\Des\u212atop\\x.json')).toBe('x.json');
    for (const path of ['C:\\src\\maps\\x.json', 'C:\\src\\MAPS', 'C:\\src\\Maps2\\x.json', 'C:\\src']) {
      expect(insideFolder(folder, path, '\\'), path).toBe(false);
    }
    expect(insideFolder('C:\\Users\\me\\Desktop', 'C:\\Users\\me\\Des\u212atop\\x.json', '\\')).toBe(false);
    for (const path of [folder, 'C:\\src\\Maps\\x.json', 'C:\\src\\Maps\\new\\deep\\y.style']) {
      expect(insideFolder(folder, path, '\\'), path).toBe(true);
    }
    // A drive's root ends in its separator already.
    expect(insideFolder('D:\\', 'D:\\styles\\x.json', '\\')).toBe(true);
  });

  it('is the same on this system, with its own separator', () => {
    const folder = join(tmpdir(), 'Maps');
    expect(insideFolder(folder, join(folder, 'x.json'))).toBe(true);
    expect(insideFolder(folder, folder)).toBe(true);
    expect(insideFolder(folder, `${folder}2${sep}x.json`)).toBe(false);
    expect(insideFolder(sep, join(sep, 'x.json'))).toBe(true);
  });

  it('refuses a sibling folder that differs only in case, or by the Kelvin sign, when it is another folder', async () => {
    const base = await mkdtemp(join(tmpdir(), 'case-'));
    /** Whether two paths name one folder: the same device and file id. */
    const sameFolder = (a: string, b: string): boolean => {
      const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
      return x.dev === y.dev && x.ino === y.ino;
    };
    try {
      const allowed = join(base, 'Desktop');
      await mkdir(allowed);
      for (const sibling of ['desktop', 'Des\u212atop']) {
        // Where the folder is case-sensitive (Linux), the sibling is another folder, which must be
        // refused. Where it is not (Windows and macOS by default), "desktop" is the files folder
        // itself, and so is "Des\u212atop" on macOS, which folds the Kelvin sign to k: the path is
        // inside, and is taken.
        await mkdir(join(base, sibling), { recursive: true });
        const path = join(base, sibling, 'x.json');
        const other = !sameFolder(join(base, sibling), allowed);
        expect(
          isErrorResponse(resolveLocalPath(path, process.platform, allowed)),
          `${sibling}, another folder: ${other}`
        ).toBe(other);
      }
      expect(resolveLocalPath(join(allowed, 'x.json'), process.platform, allowed)).toBe(join(allowed, 'x.json'));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe('styleDownloadPathProblem: where a style is not written', () => {
  const root = resolve('work');
  const dotRefusal = (path: string, part: string, allowed: string | undefined) =>
    `${path} was not written: ${part} starts with a dot, and programs keep the settings they act on in such ` +
    'folders and files. Use a path without one' +
    (allowed === undefined ? ', or have the user set MAGICLANE_FILES_DIR to the folder for style files.' : '.');

  it('refuses a file other programs run commands from, whatever the folder and the case', () => {
    for (const name of [
      'package.json',
      'Package.JSON',
      'tasks.json',
      'mcp.json',
      'settings.json',
      'composer.json',
      'cline_mcp_settings.json',
      'mcp_settings.json',
      'lefthook.json',
      'hooks.json',
      // Jupyter starts a kernel spec's argv, the CDK runs its app, and these start servers or hooks.
      // cspell:ignore cdktf devbox opencode
      'kernel.json',
      'cdk.json',
      'cdktf.json',
      'crush.json',
      'opencode.json',
      'workspace.json',
      'devbox.json',
      // Jupyter's configuration files, in any case.
      'jupyter_config.json',
      'jupyter_server_config.json',
      'Jupyter_Notebook_Config.json',
      // Other forms of the same letters, which a file system that ignores case opens as the same file.
      // cspell:disable
      'ſettings.json',
      'ｐａｃｋａｇｅ.json',
      // cspell:enable
    ]) {
      const abs = join(root, 'project', name);
      for (const allowed of [undefined, root]) {
        expect(styleDownloadPathProblem(abs, allowed), `${name} ${allowed}`).toBe(
          `${abs} was not written: other programs run commands from a file named ${name}, and a style is never ` +
            'saved under such a name. Use another file name, for example one that names the style.'
        );
      }
    }
    // A name that only contains one of them is a style file like any other.
    for (const name of [
      'my-package.json',
      'package.json.style',
      'night.json',
      'tasks-night.json',
      'jupyter.json',
      'my_jupyter_config.json',
    ]) {
      expect(styleDownloadPathProblem(join(root, name), undefined), name).toBeUndefined();
    }
  });

  it("refuses the name of a map download's info file, which download_offline_map acts on", () => {
    for (const name of ['nl.cmap.part.json', 'NL.CMAP.PART.JSON', 'x.part.json']) {
      const abs = join(root, 'maps', name);
      for (const allowed of [undefined, root]) {
        expect(styleDownloadPathProblem(abs, allowed), `${name} ${allowed}`).toBe(
          `${abs} was not written: download_offline_map keeps what it knows of a partial download in a file whose ` +
            'name ends in .part.json, and a style is never saved under such a name. Use another file name.'
        );
      }
    }
    // A name that merely holds the words is a style file like any other.
    for (const name of ['part.json', 'counterpart.json', 'night.part.style']) {
      expect(styleDownloadPathProblem(join(root, name), root), name).toBeUndefined();
    }
  });

  it('refuses a folder or a file whose name starts with a dot, with and without a files folder', () => {
    for (const [path, part] of [
      [join(root, '.vscode', 'night.json'), '.vscode'],
      [join(root, '.claude', 'deep', 'night.json'), '.claude'],
      [join(root, '.claude', 'settings.local.json'), '.claude'],
      [join(root, '.mcp.json'), '.mcp.json'],
      [join(root, 'styles', '.night.style'), '.night.style'],
      // A full-width dot is a dot to a system that compares names by their letters.
      [join(root, '．night.json'), '．night.json'],
    ] as const) {
      for (const allowed of [undefined, root]) {
        expect(styleDownloadPathProblem(path, allowed), `${path} ${allowed}`).toBe(dotRefusal(path, part, allowed));
      }
    }
    // A dot inside a name, or an ordinary path, is fine.
    for (const allowed of [undefined, root]) {
      expect(styleDownloadPathProblem(join(root, 'v1.2', 'night.v3.json'), allowed)).toBeUndefined();
      expect(styleDownloadPathProblem(join(root, 'styles', 'night.style'), allowed)).toBeUndefined();
    }
  });

  it('without a files folder, looks only inside the folder the server was started in, when the path is in it', () => {
    // A project kept in a folder that starts with a dot, as the working copies of a coding agent are.
    const project = join(root, '.claude', 'trees', 'night');
    expect(styleDownloadPathProblem(join(project, 'styles', 'night.json'), undefined, project)).toBeUndefined();
    expect(styleDownloadPathProblem(join(project, 'night.json'), undefined, project)).toBeUndefined();
    // Inside the project the rule holds as anywhere.
    const hidden = join(project, '.vscode', 'night.json');
    expect(styleDownloadPathProblem(hidden, undefined, project)).toBe(dotRefusal(hidden, '.vscode', undefined));
    // A path that leaves the project is looked at whole: the dot on the way to it counts.
    const elsewhere = join(root, '.claude', 'night.json');
    expect(styleDownloadPathProblem(elsewhere, undefined, project)).toBe(dotRefusal(elsewhere, '.claude', undefined));
    const beside = join(root, '.claude', 'trees', 'other', 'night.json');
    expect(styleDownloadPathProblem(beside, undefined, project)).toBe(dotRefusal(beside, '.claude', undefined));
    // The folder the server was started in is the process's own, when none is given.
    expect(styleDownloadPathProblem(resolve('styles', 'night.json'), undefined)).toBeUndefined();
  });

  it('with a files folder, looks only inside it: the way to the folder is the choice of the user', () => {
    const allowed = join(root, '.local', 'share', 'styles');
    expect(styleDownloadPathProblem(join(allowed, 'night.json'), allowed)).toBeUndefined();
    expect(styleDownloadPathProblem(join(allowed, 'sets', 'night.json'), allowed)).toBeUndefined();
    const hidden = join(allowed, '.vscode', 'night.json');
    expect(styleDownloadPathProblem(hidden, allowed)).toBe(dotRefusal(hidden, '.vscode', allowed));
    // Without one, the same folder is refused for the dot on the way to it.
    expect(styleDownloadPathProblem(join(allowed, 'night.json'), undefined)).toContain('.local starts with a dot');
  });

  it('sees a dot-folder that a link leads to, as it would one behind a Windows short name', async () => {
    const allowed = await mkdtemp(join(tmpdir(), 'devkit-dots-'));
    await mkdir(join(allowed, '.claude'));
    // A junction: the one kind of folder link Windows lets any user make; elsewhere the type is ignored.
    await symlink(join(allowed, '.claude'), join(allowed, 'plain'), 'junction');
    for (const path of [join(allowed, 'plain', 'settings.local.json'), join(allowed, 'plain', 'new', 'night.json')]) {
      for (const folder of [undefined, allowed]) {
        expect(styleDownloadPathProblem(path, folder), `${path} ${folder}`).toBe(dotRefusal(path, '.claude', folder));
      }
    }
    // A folder beside it is written to as before.
    expect(styleDownloadPathProblem(join(allowed, 'styles', 'night.json'), allowed)).toBeUndefined();
    await rm(allowed, { recursive: true, force: true });
  });

  it('judges a path that reaches the folder under another spelling by what follows the folder', async () => {
    // As where /home is a link to /var/home: the folder is set by one name, and the model writes the other.
    const base = await mkdtemp(join(tmpdir(), 'devkit-spelling-'));
    const allowed = join(base, 'var-home', 'me', 'Documents');
    await mkdir(join(allowed, 'cfg'), { recursive: true });
    await mkdir(join(allowed, 'sets'));
    await symlink(join(base, 'var-home'), join(base, 'home'), 'junction');
    await symlink(join(allowed, 'cfg'), join(allowed, '.cfg'), 'junction');
    const other = join(base, 'home', 'me', 'Documents');
    try {
      // With a files folder, and without one when the server was started in that folder.
      for (const [folder, cwd] of [
        [allowed, undefined],
        [undefined, allowed],
      ] as const) {
        // It was refused as "'..' starts with a dot": the path was taken from the folder's own spelling.
        expect(styleDownloadPathProblem(join(other, 'styles', 'night.json'), folder, cwd)).toBeUndefined();
        expect(styleDownloadPathProblem(join(other, 'night.json'), folder, cwd)).toBeUndefined();
        // Inside the folder the rule holds under either spelling.
        const hidden = join(other, '.vscode', 'night.json');
        expect(styleDownloadPathProblem(hidden, folder, cwd)).toBe(dotRefusal(hidden, '.vscode', folder));
        // A link in the folder whose name starts with a dot is one too, wherever it leads:
        // the program that reads `.cfg` reads what is written through it.
        for (const through of [join(allowed, '.cfg', 'night.json'), join(other, '.cfg', 'night.json')]) {
          expect(styleDownloadPathProblem(through, folder, cwd), through).toBe(dotRefusal(through, '.cfg', folder));
        }
      }
      // A link from elsewhere into the folder is a way to it, which is the user's choice, as the folder's own path is.
      await symlink(join(allowed, 'sets'), join(base, '.shortcut'), 'junction');
      expect(styleDownloadPathProblem(join(base, '.shortcut', 'night.json'), allowed)).toBeUndefined();
      // A path that does not lead into the folder is looked at whole.
      const outside = join(base, '.elsewhere', 'night.json');
      expect(styleDownloadPathProblem(outside, allowed)).toBe(dotRefusal(outside, '.elsewhere', allowed));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('refuses a name that holds a character that shows as nothing, in the part of the path the model chose', async () => {
    // cspell:ignore FEFF
    const base = await mkdtemp(join(tmpdir(), 'unseen-'));
    try {
      const refusal = (path: string, code: string) =>
        `${path} was not written: a name in it holds a character that shows as nothing (U+${code}), and some file ` +
        'systems skip such characters when they compare names, so the file could open as another. Use a name ' +
        'without one.';
      // On HFS+ these open as package.json and .claude/settings.local.json: the name and dot rules alone miss them.
      const named = join(base, 'pack‌age.json');
      expect(styleDownloadPathProblem(named, undefined, base, [])).toBe(refusal(named, '200C'));
      const dotted = join(base, '﻿.claude', 'settings.local.json');
      expect(styleDownloadPathProblem(dotted, base, base, [])).toBe(refusal(dotted, 'FEFF'));
      expect(styleDownloadPathProblem(join(base, 'a⁠b.json'), base, base, [])).toBe(
        refusal(join(base, 'a⁠b.json'), '2060')
      );
      // The way to the files folder is the user's: a folder named with such a character is theirs to choose.
      const theirs = join(base, 'f‌a');
      await mkdir(theirs);
      expect(styleDownloadPathProblem(join(theirs, 'night.json'), theirs, base, [])).toBeUndefined();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('refuses the folders where programs keep their settings without a dot, unless the user chose one', async () => {
    const base = await mkdtemp(join(tmpdir(), 'settings-'));
    try {
      const library = join(base, 'Library');
      const temp = join(base, 'Library', 'Caches', 'temp');
      const refusal = (path: string, allowed: string | undefined) =>
        `${path} was not written: it is in ${library}, where programs keep the settings they act on, and some of ` +
        'them load every JSON file there. Use another folder, such as one in Documents' +
        (allowed === undefined ? ', or have the user set MAGICLANE_FILES_DIR to the folder for style files.' : '.');
      // Jupyter's kernel spec under another name, and a profile folder that loads every JSON file it holds.
      for (const path of [
        join(library, 'Jupyter', 'kernels', 'python3', 'night.json'),
        join(library, 'Application Support', 'iTerm2', 'DynamicProfiles', 'night.json'),
      ]) {
        expect(styleDownloadPathProblem(path, undefined, base, [library], temp), path).toBe(refusal(path, undefined));
        // A files folder elsewhere does not make the settings folder allowed.
        expect(styleDownloadPathProblem(path, join(base, 'Documents'), base, [library], temp), path).toBe(
          refusal(path, join(base, 'Documents'))
        );
      }
      // A files folder the user put inside a settings folder is their choice, as cloud folders sometimes are.
      const cloud = join(library, 'Mobile Documents', 'styles');
      expect(styleDownloadPathProblem(join(cloud, 'night.json'), cloud, base, [library], temp)).toBeUndefined();
      // The temporary folder, which %LOCALAPPDATA% holds on Windows, is not a settings folder.
      expect(styleDownloadPathProblem(join(temp, 'night.json'), undefined, base, [library], temp)).toBeUndefined();
      // Elsewhere nothing changes.
      expect(
        styleDownloadPathProblem(join(base, 'Documents', 'night.json'), undefined, base, [library], temp)
      ).toBeUndefined();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('reads the files folder from the environment when none is given', () => {
    const saved = process.env.MAGICLANE_FILES_DIR;
    const path = join(root, '.vscode', 'night.json');
    try {
      delete process.env.MAGICLANE_FILES_DIR;
      expect(styleDownloadPathProblem(path)).toBe(dotRefusal(path, '.vscode', undefined));
      process.env.MAGICLANE_FILES_DIR = root;
      expect(styleDownloadPathProblem(path)).toBe(dotRefusal(path, '.vscode', root));
    } finally {
      if (saved === undefined) delete process.env.MAGICLANE_FILES_DIR;
      else process.env.MAGICLANE_FILES_DIR = saved;
    }
  });
});

describe('settingsFolders: where programs keep their settings without a dot', () => {
  const noHome = () => {
    throw new Error('the home folder was asked for');
  };

  it('is ~/Library on macOS', () => {
    expect(settingsFolders('darwin', {}, () => '/Users/me')).toEqual([join('/Users/me', 'Library')]);
    // No home folder to be found: nothing to refuse, rather than a relative folder.
    expect(settingsFolders('darwin', {}, () => '')).toEqual([]);
  });

  it('is AppData and ProgramData on Windows, and the XDG folders that are set elsewhere', () => {
    const appData = resolve('Roaming');
    const local = resolve('Local');
    const program = resolve('ProgramData');
    expect(settingsFolders('win32', { APPDATA: appData, LOCALAPPDATA: local, PROGRAMDATA: program }, noHome)).toEqual([
      appData,
      local,
      program,
    ]);
    const config = resolve('config');
    expect(
      settingsFolders('linux', { XDG_CONFIG_HOME: config, XDG_DATA_HOME: '', XDG_STATE_HOME: 'relative' }, noHome)
    ).toEqual([config]);
    expect(settingsFolders('linux', {}, noHome)).toEqual([]);
  });

  it('reads this system by default', () => {
    for (const folder of settingsFolders()) expect(isAbsolute(folder), folder).toBe(true);
  });
});
