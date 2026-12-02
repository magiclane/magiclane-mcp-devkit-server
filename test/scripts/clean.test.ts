/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The clean script (scripts/clean.js): `npm run clean` removes the build output, and
 * `npm run clean:deep` also what the tools generate, but never a file of the user's that git
 * ignores, such as .env.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cleanTargets } from '../../scripts/clean.js';

const script = fileURLToPath(new URL('../../scripts/clean.js', import.meta.url));

/** A stand-in project folder, with what the tools generate and what the user keeps. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clean-'));
  const files = [
    // Generated.
    'dist/devkit-server.esm.js',
    'coverage/index.html',
    'node_modules/zod/package.json',
    '.husky/_/pre-commit',
    'test-output/a.txt',
    'eslint-report.json',
    'magiclane-mcp-devkit-server-1.0.0.tgz',
    'magiclane-mcp-devkit-1.0.0.mcpb',
    'npm-shrinkwrap.json',
    'tsconfig.tsbuildinfo',
    'npm-debug.log.1234',
    // The user's, or the project's own.
    '.env',
    '.env.local',
    '.husky/pre-commit',
    '.vscode/settings.json',
    'src/index.ts',
    'package.json',
    'notes/release.tgz.txt',
    'CLAUDE-SECURITY-20261201-144908/CLAUDE-SECURITY-RESULTS.md',
  ];
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), 'x');
  }
  return dir;
}

const run = (dir: string, ...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });

describe('cleanTargets', () => {
  it('names the build output for a clean, and what the tools generate besides for a deep clean', () => {
    expect(cleanTargets(false, ['x.tgz', '.env'])).toEqual(['dist', 'coverage']);
    expect(cleanTargets(true, ['.env', 'b.mcpb', 'a.tgz', 'src', 'npm-shrinkwrap.json', 'package.json'])).toEqual([
      'dist',
      'coverage',
      'node_modules',
      '.husky/_',
      'test-output',
      'eslint-report.json',
      'a.tgz',
      'b.mcpb',
      'npm-shrinkwrap.json',
    ]);
  });
});

describe('scripts/clean.js', () => {
  it('removes the build output only, without --deep', () => {
    const dir = project();
    try {
      const done = run(dir);
      expect(done.status, done.stderr).toBe(0);
      expect(existsSync(join(dir, 'dist'))).toBe(false);
      expect(existsSync(join(dir, 'coverage'))).toBe(false);
      expect(existsSync(join(dir, 'node_modules/zod/package.json'))).toBe(true);
      expect(existsSync(join(dir, 'magiclane-mcp-devkit-server-1.0.0.tgz'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with --deep, leaves what a fresh clone holds and every file of the user', () => {
    const dir = project();
    try {
      const done = run(dir, '--deep');
      expect(done.status, done.stderr).toBe(0);
      expect(done.stdout).toContain('Run npm ci to install the dependencies again');
      for (const gone of [
        'dist',
        'coverage',
        'node_modules',
        '.husky/_',
        'test-output',
        'eslint-report.json',
        'magiclane-mcp-devkit-server-1.0.0.tgz',
        'magiclane-mcp-devkit-1.0.0.mcpb',
        'npm-shrinkwrap.json',
        'tsconfig.tsbuildinfo',
        'npm-debug.log.1234',
      ]) {
        expect(existsSync(join(dir, gone)), gone).toBe(false);
      }
      for (const kept of [
        '.env',
        '.env.local',
        '.husky/pre-commit',
        '.vscode/settings.json',
        'src/index.ts',
        'package.json',
        'notes/release.tgz.txt',
        'CLAUDE-SECURITY-20261201-144908/CLAUDE-SECURITY-RESULTS.md',
      ]) {
        expect(readFileSync(join(dir, kept), 'utf8'), kept).toBe('x');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
