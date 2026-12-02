/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Removes what the project's own tools generate, using only Node.js built-ins (no devDependency
 * on shx), so it works in dev and production environments alike.
 *   node scripts/clean.js          the build output: dist/ and coverage/ (npm run clean)
 *   node scripts/clean.js --deep   also the dependencies, the git hooks husky writes, and what a
 *                                  release or a tool leaves at the top (npm run clean:deep): the
 *                                  folder then holds what a fresh clone holds
 * It never removes a file of yours that git ignores, such as .env or editor settings: the deep
 * clean names what it removes, where `git clean -xdf` would take those too.
 *
 * Resilient to:
 *   - ENOENT: a target that does not exist (handled by `force: true`)
 *   - EACCES / EPERM: a target owned by another user (common in Docker images where `dist/` was
 *     created at image build time by root and the runtime container runs as a non-root user).
 *     We log a warning and continue so the subsequent rollup step can overwrite files it owns
 *     rather than aborting the whole build.
 */
import { readdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The build output, which `npm run clean` removes before a build. */
export const BUILD_OUTPUT = ['dist', 'coverage'];

/** Folders and files the tools write, which the deep clean removes too. */
export const GENERATED = ['node_modules', '.husky/_', 'test-output', 'eslint-report.json'];

/**
 * Files at the top that the release or a tool leaves: the npm tarball, a .mcpb, the shrinkwrap a
 * stopped release left behind (npm ci would install from it, without the dev dependencies),
 * TypeScript's build info and npm's debug logs.
 */
export const GENERATED_FILES = /^(?:.+\.tgz|.+\.mcpb|npm-shrinkwrap\.json|.+\.tsbuildinfo|npm-debug\.log.*)$/;

/**
 * What a clean removes, as paths relative to the project's top folder.
 *
 * @param {boolean} deep - The deep clean (`--deep`) rather than the build output alone
 * @param {string[]} topEntries - The names in the top folder
 * @returns {string[]}
 */
export function cleanTargets(deep, topEntries) {
  if (!deep) return [...BUILD_OUTPUT];
  return [...BUILD_OUTPUT, ...GENERATED, ...topEntries.filter((name) => GENERATED_FILES.test(name)).sort()];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const deep = process.argv.includes('--deep');
  for (const target of cleanTargets(deep, readdirSync('.'))) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch (err) {
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        console.warn(`[clean] Skipping ${target}: ${err.code} (${err.message}). Continuing.`);
        continue;
      }
      throw err;
    }
  }
  if (deep) {
    console.log('[clean] Removed the dependencies, the build, coverage, the git hooks and release leftovers.');
    console.log('[clean] Run npm ci to install the dependencies again; until then git runs no hooks.');
  }
}
