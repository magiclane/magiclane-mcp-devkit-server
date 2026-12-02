/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadStyle } from '../../src/services/style-download.js';
import { isErrorResponse } from '../../src/types/index.js';
import { scriptedFetch, testDeps } from '../fixtures/fake-fetch.js';
import { MINIMAL_DOCUMENT, STYLE_ID } from '../fixtures/styles.js';
import { asWindows } from '../fixtures/platform.js';

describe('downloadStyle', () => {
  it('returns JSON inline when no path is given', async () => {
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: MINIMAL_DOCUMENT }]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'json' }, { ...testDeps(), fetchImpl });
    expect(calls[0].url).not.toContain('format=');
    expect(!isErrorResponse(res) && res.data).toEqual(MINIMAL_DOCUMENT);
  });

  it('writes a binary to the given path and reports the filename', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const target = join(dir, 'out', 'style.bin');
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 200,
        text: 'BIN',
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="(Desktop) x (id).style"',
        },
      },
    ]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'proto', path: target }, { ...testDeps(), fetchImpl });
    expect(calls[0].url).toContain('format=proto');
    expect(isErrorResponse(res)).toBe(false);
    if (isErrorResponse(res)) return;
    expect(res.path).toBe(target);
    expect(res.bytes).toBe(3);
    expect(res.filename).toBe('(Desktop) x (id).style');
    expect(await readFile(target, 'utf-8')).toBe('BIN');
  });

  it('returns a small binary base64-encoded without a path', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: 'BIN', headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'proto' }, { ...testDeps(), fetchImpl });
    expect(!isErrorResponse(res) && res.base64).toBe(Buffer.from('BIN').toString('base64'));
  });

  it('surfaces build_timeout', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 504, body: { code: 'build_timeout', message: 'slow' } }]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'proto' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.code).toBe('build_timeout');
  });
});

describe('downloadStyle failure paths', () => {
  it('refuses a path that cannot be created before downloading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const blocker = join(dir, 'file');
    await writeFile(blocker, 'x');
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, text: 'BIN', headers: { 'content-type': 'application/octet-stream' } },
    ]);
    // A path *under* a regular file cannot be created.
    const res = await downloadStyle(
      { id: STYLE_ID, format: 'proto', path: join(blocker, 'sub', 'x.style') },
      { ...testDeps(), fetchImpl }
    );
    expect(isErrorResponse(res) && res.code).toBe('validation');
    expect(isErrorResponse(res) && res.error).toContain('cannot be created');
    expect(calls).toHaveLength(0);
  });

  it('reports a JSON download that does not parse', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: '{broken', headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'json' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.code).toBe('non_json');
  });

  it('refuses to inline a binary over 2 MiB', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024 + 1);
    const { fetchImpl } = scriptedFetch([
      { status: 200, text: big, headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const res = await downloadStyle({ id: STYLE_ID, format: 'proto' }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.status_code).toBe(413);
    expect(isErrorResponse(res) && res.error).toContain('with a path');
  });
});

describe('downloadStyle: where a file may be written', () => {
  const binary = { status: 200, text: 'BIN', headers: { 'content-type': 'application/octet-stream' } };

  it('refuses a network path before asking the portal', async () => {
    const { fetchImpl, calls } = scriptedFetch([]);
    const res = await asWindows(() =>
      downloadStyle(
        { id: STYLE_ID, format: 'json', path: '\\\\server\\share\\style.json' },
        { ...testDeps(), fetchImpl }
      )
    );
    expect(isErrorResponse(res) && res.code).toBe('validation');
    expect(isErrorResponse(res) && res.error).toContain('network or device path');
    expect(calls).toHaveLength(0);
  });

  it('does not write a style where another program would run it, and asks the portal for nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    // The project's own package.json: with overwrite, the style would replace its scripts.
    await writeFile(join(dir, 'package.json'), '{"scripts":{"test":"vitest"}}', 'utf-8');
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: MINIMAL_DOCUMENT }]);
    const download = (path: string) =>
      downloadStyle({ id: STYLE_ID, format: 'json', path, overwrite: true }, { ...testDeps(), fetchImpl });

    const saved = process.env.MAGICLANE_FILES_DIR;
    delete process.env.MAGICLANE_FILES_DIR;
    try {
      const named = await download(join(dir, 'package.json'));
      expect(named).toMatchObject({ code: 'validation', status_code: 400 });
      expect(isErrorResponse(named) && named.error).toContain(
        'other programs run commands from a file named package.json'
      );
      expect(await readFile(join(dir, 'package.json'), 'utf-8')).toBe('{"scripts":{"test":"vitest"}}');

      for (const path of [
        join(dir, '.vscode', 'tasks.json'),
        join(dir, '.mcp.json'),
        join(dir, '.claude', 'night.json'),
      ]) {
        const hidden = await download(path);
        expect(isErrorResponse(hidden) && hidden.code, path).toBe('validation');
        expect(existsSync(path), path).toBe(false);
      }
      // No folder was made for them, and the style was never asked for.
      expect(existsSync(join(dir, '.vscode'))).toBe(false);
      expect(calls).toHaveLength(0);

      // With a files folder, the same places inside it are refused: it is often a project's folder.
      process.env.MAGICLANE_FILES_DIR = dir;
      expect(isErrorResponse(await download('package.json'))).toBe(true);
      for (const path of ['.mcp.json', join('.claude', 'settings.local.json'), join('.styles', 'night.json')]) {
        const hidden = await download(path);
        expect(isErrorResponse(hidden) && hidden.error, path).toContain('starts with a dot');
        expect(existsSync(join(dir, path)), path).toBe(false);
      }
      expect(existsSync(join(dir, '.claude'))).toBe(false);
      expect(calls).toHaveLength(0);
      const theirs = await download(join('styles', 'night.json'));
      expect(!isErrorResponse(theirs) && theirs.path).toBe(join(dir, 'styles', 'night.json'));
      expect(calls).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.MAGICLANE_FILES_DIR;
      else process.env.MAGICLANE_FILES_DIR = saved;
    }
  });

  it('keeps a file that exists unless overwrite is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const target = join(dir, 'night.json');
    await writeFile(target, '{"mine":true}', 'utf-8');
    const { fetchImpl, calls } = scriptedFetch([{ status: 200, body: MINIMAL_DOCUMENT }]);

    const kept = await downloadStyle({ id: STYLE_ID, format: 'json', path: target }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(kept) && kept.error).toContain('already exists and was not replaced');
    expect(calls).toHaveLength(0);
    expect(await readFile(target, 'utf-8')).toBe('{"mine":true}');

    const replaced = await downloadStyle(
      { id: STYLE_ID, format: 'json', path: target, overwrite: true },
      { ...testDeps(), fetchImpl }
    );
    expect(!isErrorResponse(replaced) && replaced.path).toBe(target);
    expect(JSON.parse(await readFile(target, 'utf-8'))).toEqual(MINIMAL_DOCUMENT);
  });

  it('does not replace a file that appears between the check and the write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const target = join(dir, 'late.style');
    const { fetchImpl: answer } = scriptedFetch([binary]);
    // The file is created while the portal is answering.
    const fetchImpl = (async (...args: Parameters<typeof fetch>) => {
      await writeFile(target, 'THEIRS', 'utf-8');
      return answer(...args);
    }) as typeof fetch;
    const res = await downloadStyle({ id: STYLE_ID, format: 'proto', path: target }, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(res) && res.error).toMatch(/Downloaded 3 bytes but could not write/);
    expect(await readFile(target, 'utf-8')).toBe('THEIRS');
  });
});

describe('downloadStyle over HTTP (localFiles: false)', () => {
  const remote = { localFiles: false };

  it('never writes to the server, even when a path slips through', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devkit-'));
    const target = join(dir, 'style.json');
    const { fetchImpl } = scriptedFetch([{ status: 200, body: MINIMAL_DOCUMENT }]);
    const res = await downloadStyle(
      { id: STYLE_ID, format: 'json', path: target },
      { ...testDeps(), fetchImpl },
      remote
    );
    expect(isErrorResponse(res)).toBe(false);
    if (isErrorResponse(res)) return;
    expect(res.path).toBeUndefined();
    expect(res.data).toEqual(MINIMAL_DOCUMENT);
    expect(existsSync(target)).toBe(false);
  });

  it('does not tell the client to pass a path', async () => {
    const small = scriptedFetch([
      { status: 200, text: 'BIN', headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const ok = await downloadStyle(
      { id: STYLE_ID, format: 'proto' },
      { ...testDeps(), fetchImpl: small.fetchImpl },
      remote
    );
    expect(!isErrorResponse(ok) && ok.note).not.toContain('path');

    const big = scriptedFetch([
      { status: 200, text: 'x'.repeat(2 * 1024 * 1024 + 1), headers: { 'content-type': 'application/octet-stream' } },
    ]);
    const tooBig = await downloadStyle(
      { id: STYLE_ID, format: 'proto' },
      { ...testDeps(), fetchImpl: big.fetchImpl },
      remote
    );
    expect(isErrorResponse(tooBig) && tooBig.status_code).toBe(413);
    expect(isErrorResponse(tooBig) && tooBig.error).not.toContain('with a path');
    expect(isErrorResponse(tooBig) && tooBig.error).toContain('local (stdio) server');
  });
});
