/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The npm-shrinkwrap.json that `npm run release` packs into the npm package (scripts/shrinkwrap.mjs):
 * the production part of package-lock.json, so that `npx` installs the dependency versions the
 * release checked, and npm puts it in the tarball although `files` does not name it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SHRINKWRAP, packedTarball, productionShrinkwrap } from '../../scripts/shrinkwrap.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

type Entry = { version?: string; dev?: boolean; optional?: boolean; dependencies?: Record<string, string> };
type Lock = { name: string; version: string; lockfileVersion: number; packages: Record<string, Entry> };

describe('productionShrinkwrap', () => {
  it('keeps every package a user installs, and leaves out what only development needs', () => {
    const lock = {
      name: 'demo',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'demo', version: '1.0.0', dependencies: { a: '^1.0.0' }, devDependencies: { t: '^2.0.0' } },
        'node_modules/a': { version: '1.2.3', integrity: 'sha512-a', dependencies: { b: '^1.0.0' } },
        'node_modules/b': { version: '1.0.1', integrity: 'sha512-b' },
        'node_modules/c': { version: '3.0.0', optional: true },
        'node_modules/t': { version: '2.0.0', dev: true },
        'node_modules/t/node_modules/b': { version: '0.9.0', dev: true },
        'node_modules/w': { version: '1.0.0', dev: true, optional: true },
      },
    };
    const before = JSON.stringify(lock);
    expect(productionShrinkwrap(lock)).toEqual({
      name: 'demo',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'demo', version: '1.0.0', dependencies: { a: '^1.0.0' } },
        'node_modules/a': { version: '1.2.3', integrity: 'sha512-a', dependencies: { b: '^1.0.0' } },
        'node_modules/b': { version: '1.0.1', integrity: 'sha512-b' },
        'node_modules/c': { version: '3.0.0', optional: true },
      },
    });
    // The lockfile it was made from is not changed.
    expect(JSON.stringify(lock)).toBe(before);
  });

  it('refuses a lockfile without a packages section', () => {
    for (const lock of [
      { lockfileVersion: 1, dependencies: {} },
      { lockfileVersion: 3, packages: null },
    ]) {
      expect(() => productionShrinkwrap(lock)).toThrow('needs lockfileVersion 2 or 3');
    }
  });

  it("pins this package's production dependencies at the versions of package-lock.json", () => {
    const lock = JSON.parse(read('package-lock.json')) as Lock;
    const shrinkwrap = productionShrinkwrap(lock) as Lock;
    const kept = Object.keys(shrinkwrap.packages).filter((path) => path !== '');
    expect(kept.length).toBe(Object.entries(lock.packages).filter(([path, e]) => path !== '' && !e.dev).length);
    expect(kept.length).toBeGreaterThan(0);
    for (const path of kept) {
      expect(shrinkwrap.packages[path], path).toEqual(lock.packages[path]);
      expect(shrinkwrap.packages[path].dev, path).toBeUndefined();
    }
    // Every dependency of package.json is pinned, and no development tool is.
    const pkg = JSON.parse(read('package.json')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    for (const name of Object.keys(pkg.dependencies)) expect(kept, name).toContain(`node_modules/${name}`);
    for (const name of Object.keys(pkg.devDependencies)) expect(kept, name).not.toContain(`node_modules/${name}`);
    expect(shrinkwrap.packages[''].dependencies).toEqual(pkg.dependencies);
    expect(shrinkwrap.packages['']).not.toHaveProperty('devDependencies');
  });
});

describe('packedTarball', () => {
  const files = [{ path: 'package.json' }, { path: SHRINKWRAP }];
  it('reads what npm 11 and older print: an array with an entry per package', () => {
    const output = JSON.stringify([
      { name: '@magiclane/mcp-devkit-server', filename: 'magiclane-mcp-devkit-server-1.0.0.tgz', files },
    ]);
    expect(packedTarball(output)).toEqual({
      filename: 'magiclane-mcp-devkit-server-1.0.0.tgz',
      files: ['package.json', SHRINKWRAP],
    });
  });

  it('reads what npm 12 prints: an object keyed by the package name', () => {
    const output = JSON.stringify({
      '@magiclane/mcp-devkit-server': { filename: 'magiclane-mcp-devkit-server-1.0.0.tgz', files },
    });
    expect(packedTarball(output)).toEqual({
      filename: 'magiclane-mcp-devkit-server-1.0.0.tgz',
      files: ['package.json', SHRINKWRAP],
    });
  });

  it('refuses anything else, so the release stops rather than pass a tarball it could not read', () => {
    for (const output of ['[]', '{}', 'null', '"x"', '[{"files":[]},{"files":[]}]', '{"a":{"name":"a"}}']) {
      expect(() => packedTarball(output), output).toThrow(
        'npm pack --json did not describe one package with its files'
      );
    }
  });
});

describe('the npm tarball', () => {
  it('carries npm-shrinkwrap.json, which package.json files names, when npm 11 or older packs it', () => {
    // A copy of what npm packs from: package.json, the two bundles it names, and the shrinkwrap.
    const dir = mkdtempSync(join(tmpdir(), 'shrinkwrap-pack-'));
    try {
      // Without its scripts: npm pack runs prepare even with --ignore-scripts, and the copy has no scripts/ folder.
      const pkg = JSON.parse(read('package.json')) as Record<string, unknown>;
      delete pkg.scripts;
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
      mkdirSync(join(dir, 'dist'));
      for (const bundle of ['devkit-server.esm.js', 'devkit-server-http.esm.js']) {
        writeFileSync(join(dir, 'dist', bundle), '#!/usr/bin/env node\n');
      }
      const lock = JSON.parse(read('package-lock.json')) as Lock;
      writeFileSync(join(dir, SHRINKWRAP), JSON.stringify(productionShrinkwrap(lock), null, 2));
      const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: dir,
        encoding: 'utf8',
        shell: process.platform === 'win32',
      });
      expect(packed.status, packed.stderr).toBe(0);
      const files = packedTarball(packed.stdout).files;
      const npm = spawnSync('npm', ['--version'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' });
      if (Number.parseInt(npm.stdout, 10) >= 12) {
        // npm 12 neither packs nor honours npm-shrinkwrap.json, so npm run release stops there
        // ("holds no npm-shrinkwrap.json; do not publish it"): release with npm 10 or 11.
        expect(files).not.toContain(SHRINKWRAP);
      } else {
        expect(files).toContain(SHRINKWRAP);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is packed with the shrinkwrap, which is removed before the dev install is restored', () => {
    const release = read('scripts/release.js');
    const at = (text: string): number => {
      const index = release.indexOf(text);
      expect(index, text).toBeGreaterThan(-1);
      return index;
    };
    // Written after the production install and the start check, and before npm pack.
    expect(at('writeFileSync(SHRINKWRAP')).toBeGreaterThan(at("run('node scripts/smoke.mjs');"));
    expect(at('writeFileSync(SHRINKWRAP')).toBeLessThan(at("execSync('npm pack --ignore-scripts --json'"));
    // Removed in the finally block, before npm ci, which would otherwise install from it without devDeps.
    expect(at('rmSync(SHRINKWRAP, { force: true })')).toBeGreaterThan(at('} finally {'));
    expect(at('rmSync(SHRINKWRAP, { force: true })')).toBeLessThan(at("run('npm ci'); // 8."));
  });
});
