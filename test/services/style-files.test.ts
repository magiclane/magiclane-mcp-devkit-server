/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

// cspell:ignore mkfifo pagemap
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { constants, mkdir, mkdtemp, open, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { hasStyleSection, readStyleDocumentFile, readStyleFile } from '../../src/services/style-files.js';
import { isErrorResponse } from '../../src/types/index.js';
import { MINIMAL_DOCUMENT } from '../fixtures/styles.js';
import { asWindows } from '../fixtures/platform.js';

// What the system reports of a file, and what is under its name when it is opened, are scripted
// where a test stands for a file whose size is not reported, or one swapped in after the look.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, stat: vi.fn(real.stat), open: vi.fn(real.open) };
});

/** What a regular file of `size` bytes looks like by its path: /proc reports 0 for files that hold far more. */
const aFileOf = (size: number): Stats => ({ isFile: () => true, size }) as Stats;

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'devkit-files-'));
});

describe('readStyleFile', () => {
  it('reads a JSON file and ignores a byte-order mark', async () => {
    const path = join(dir, 'bom.json');
    await writeFile(path, '\uFEFF' + JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const file = await readStyleFile(path);
    if (isErrorResponse(file)) throw new Error(file.error);
    expect(file.doc).toEqual(MINIMAL_DOCUMENT);
    expect(isAbsolute(file.abs)).toBe(true);
  });

  it('reports a missing file and a non-JSON file as validation errors naming the path', async () => {
    const missing = await readStyleFile(join(dir, 'missing.json'));
    expect(isErrorResponse(missing) && missing.code).toBe('validation');
    expect(isErrorResponse(missing) && missing.error).toMatch(/^Could not read .*missing\.json/);

    const path = join(dir, 'not-json.json');
    await writeFile(path, '{ not json', 'utf-8');
    const bad = await readStyleFile(path);
    expect(isErrorResponse(bad) && bad.code).toBe('validation');
    expect(isErrorResponse(bad) && bad.error).toMatch(/not-json\.json is not valid JSON/);
  });
});

describe('readStyleFile: what it will not read or reveal', () => {
  it('refuses a network path without opening it', async () => {
    const res = await asWindows(() => readStyleFile('\\\\server\\share\\style.json'));
    expect(isErrorResponse(res) && res.code).toBe('validation');
    expect(isErrorResponse(res) && res.error).toContain('network or device path');
  });

  it('says nothing of the content of a file that is not a JSON object', async () => {
    const secret = join(dir, 'credentials.txt');
    await writeFile(secret, 'SECRET_ACCESS_KEY=hunter2hunter2\n', 'utf-8');
    const list = join(dir, 'list.json');
    await writeFile(list, '["SECRET_ITEM"]', 'utf-8');
    for (const path of [secret, list]) {
      const res = await readStyleFile(path);
      expect(isErrorResponse(res) && res.code).toBe('validation');
      expect(isErrorResponse(res) && res.error).toMatch(/does not hold a style document: it is not a JSON object\.$/);
      expect(JSON.stringify(res)).not.toContain('SECRET');
    }
  });

  it('refuses a folder and a file larger than a style can be', async () => {
    await mkdir(join(dir, 'folder.json'));
    const folder = await readStyleFile(join(dir, 'folder.json'));
    expect(isErrorResponse(folder) && folder.error).toMatch(/^Could not read .*folder\.json: it is not a file\.$/);

    // The limit is a style's size by default; a small one here, so no large file is written.
    const big = join(dir, 'big.json');
    await writeFile(big, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const tooBig = await readStyleFile(big, 10);
    expect(isErrorResponse(tooBig) && tooBig.code).toBe('validation');
    expect(isErrorResponse(tooBig) && tooBig.error).toMatch(/big\.json: it has \d+ bytes; a style has at most 10\.$/);
    expect(isErrorResponse(await readStyleFile(big))).toBe(false);
  });

  it('reads no more than a style can be, whatever size the system reports', async () => {
    const path = join(dir, 'unknown-size.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    // As /proc reports its files: a regular file of 0 bytes, which holds far more.
    vi.mocked(stat).mockResolvedValueOnce(aFileOf(0));
    const res = await readStyleFile(path, 10);
    expect(isErrorResponse(res) && res.code).toBe('validation');
    expect(isErrorResponse(res) && res.error).toMatch(
      /unknown-size\.json: it has more than 10 bytes; a style has at most 10\.$/
    );
    // A file exactly as large as the limit is read whole.
    const exact = JSON.stringify(MINIMAL_DOCUMENT).length;
    vi.mocked(stat).mockResolvedValueOnce(aFileOf(0));
    expect(isErrorResponse(await readStyleFile(path, exact))).toBe(false);
  });

  it('on Linux, stops reading a /proc file at the limit', async (context) => {
    if (!existsSync('/proc/self/status')) return context.skip();
    const res = await readStyleFile('/proc/self/status', 100);
    expect(isErrorResponse(res) && res.error).toBe(
      'Could not read /proc/self/status: it has more than 100 bytes; a style has at most 100.'
    );
    // One that takes reads of whole 8-byte entries only, and is far larger than any style.
    if (!existsSync('/proc/self/pagemap')) return context.skip();
    const map = await readStyleFile('/proc/self/pagemap', 100);
    expect(isErrorResponse(map) && map.error).toBe(
      'Could not read /proc/self/pagemap: it has more than 100 bytes; a style has at most 100.'
    );
  });

  it('looks at the file again once it is open, and refuses what was put under the name meanwhile', async () => {
    const path = join(dir, 'swapped.json');
    await writeFile(path, JSON.stringify(MINIMAL_DOCUMENT), 'utf-8');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let opened: Awaited<ReturnType<typeof real.open>> | undefined;
    vi.mocked(open).mockImplementationOnce(async (file, flags) => {
      opened = await real.open(file, flags);
      // What the open file is: something other than the file that was looked at.
      return Object.assign(opened, { stat: async () => ({ isFile: () => false }) as Stats });
    });
    const res = await readStyleFile(path);
    expect(isErrorResponse(res) && res.error).toMatch(/swapped\.json: it is not a file\.$/);
    // It was closed again.
    expect(opened?.fd).toBe(-1);
  });

  it('opens a pipe put under the name without waiting for a writer, and refuses it', async (context) => {
    // Windows has no named pipes in its file system.
    if (process.platform === 'win32') return context.skip();
    const fifo = join(dir, 'pipe.json');
    try {
      execFileSync('mkfifo', [fifo]);
    } catch {
      return context.skip();
    }
    // Seen by its path, a pipe is not opened at all.
    const seen = await readStyleFile(fifo);
    expect(isErrorResponse(seen) && seen.error).toMatch(/pipe\.json: it is not a file\.$/);
    expect(open).not.toHaveBeenCalledWith(fifo, expect.anything());
    // Put there after the look, it is opened at once, and refused.
    vi.mocked(stat).mockResolvedValueOnce(aFileOf(0));
    const swapped = await readStyleFile(fifo);
    expect(isErrorResponse(swapped) && swapped.error).toMatch(/pipe\.json: it is not a file\.$/);
    expect(open).toHaveBeenCalledWith(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
  });

  it('reports broken JSON by line and column, never by quoting it', async () => {
    // The parser names no position for a bare word: its own message quotes the file instead.
    const token = join(dir, 'broken-token.json');
    await writeFile(token, '{"password": hunter2hunter2hunter2}', 'utf-8');
    const bare = await readStyleFile(token);
    expect(isErrorResponse(bare) && bare.error).toMatch(/broken-token\.json is not valid JSON at line 1, column 14\.$/);
    expect(JSON.stringify(bare)).not.toContain('hunter2');

    const lower = join(dir, 'broken-lower.json');
    await writeFile(lower, '{\n  "a": "it\'s fine",\n  "b": \'SECRET\'\n}', 'utf-8');
    const quoted = await readStyleFile(lower);
    expect(isErrorResponse(quoted) && quoted.error).toMatch(/is not valid JSON at line 3, column 8\.$/);
    expect(JSON.stringify(quoted)).not.toContain('SECRET');

    // Nor for a file that stops too early: the place is its end.
    const cut = join(dir, 'broken-cut.json');
    await writeFile(cut, '{"a":', 'utf-8');
    const early = await readStyleFile(cut);
    expect(isErrorResponse(early) && early.error).toMatch(/is not valid JSON at line 1, column 6\.$/);

    const comma = join(dir, 'broken-comma.json');
    await writeFile(comma, '{\n  "sources_list": [],\n  "SECRET_NAME": 1,\n}', 'utf-8');
    const placed = await readStyleFile(comma);
    expect(isErrorResponse(placed) && placed.error).toMatch(
      /broken-comma\.json is not valid JSON at line 4, column 1\.$/
    );
    expect(JSON.stringify(placed)).not.toContain('SECRET');

    const oneLine = join(dir, 'broken-one-line.json');
    await writeFile(oneLine, '{"a":1,}', 'utf-8');
    const first = await readStyleFile(oneLine);
    expect(isErrorResponse(first) && first.error).toMatch(/is not valid JSON at line 1, column 8\.$/);
  });

  it('hasStyleSection is true for a document with at least one of the required sections', () => {
    expect(hasStyleSection(MINIMAL_DOCUMENT)).toBe(true);
    expect(hasStyleSection({ icons_section: {} })).toBe(true);
    expect(hasStyleSection({ name: 'app', scripts: {} })).toBe(false);
    expect(hasStyleSection({})).toBe(false);
  });
});

describe('readStyleDocumentFile', () => {
  it('returns a style document with its unknown keys kept', async () => {
    const path = join(dir, 'style.json');
    await writeFile(path, JSON.stringify({ ...MINIMAL_DOCUMENT, metadata: { colours: [] }, extra: 1 }), 'utf-8');
    const file = await readStyleDocumentFile(path);
    if (isErrorResponse(file)) throw new Error(file.error);
    expect(file.data).toEqual({ ...MINIMAL_DOCUMENT, metadata: { colours: [] }, extra: 1 });
  });

  it('refuses a file that is not a style document, naming the file and the missing section', async () => {
    const path = join(dir, 'partial.json');
    await writeFile(path, JSON.stringify({ sources_list: {}, map_schemes_section: {} }), 'utf-8');
    const res = await readStyleDocumentFile(path);
    expect(isErrorResponse(res) && res.code).toBe('validation');
    expect(isErrorResponse(res) && res.error).toMatch(/partial\.json does not hold a style document: icons_section/);
  });

  it('passes a read error through unchanged', async () => {
    const res = await readStyleDocumentFile(join(dir, 'missing.json'));
    expect(isErrorResponse(res) && res.error).toMatch(/^Could not read/);
  });
});
