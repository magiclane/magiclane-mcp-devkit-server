/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The npm-shrinkwrap.json the npm package ships. npm never publishes package-lock.json, and
 * ignores the lockfile of a package it installs, so without a shrinkwrap every `npx` start
 * resolves the newest versions the ranges in package.json allow: versions the release never
 * tested or audited. npm does honour a package's npm-shrinkwrap.json, so the release writes one
 * from the production part of package-lock.json: the dependency tree that `npm run check` and
 * `npm audit --omit=dev` checked, which the .mcpb and the Docker image also carry.
 */

/** The file npm reads a package's pinned dependency tree from. */
export const SHRINKWRAP = 'npm-shrinkwrap.json';

/**
 * The production part of a package-lock.json (lockfileVersion 2 or 3): every package that is
 * not only a development dependency, with the same versions, sources and integrity hashes. The
 * root entry keeps its dependencies but loses its devDependencies, which a user's install never
 * reads and which the shrinkwrap no longer holds.
 *
 * @param {Record<string, unknown>} lock - package-lock.json, parsed
 * @returns {Record<string, unknown>} npm-shrinkwrap.json, to be written as JSON
 * @throws {Error} When the lockfile has no `packages` section (lockfileVersion 1)
 */
export function productionShrinkwrap(lock) {
  const packages = /** @type {Record<string, Record<string, unknown>> | undefined} */ (lock.packages);
  if (packages === null || typeof packages !== 'object') {
    throw new Error('package-lock.json has no "packages" section; it needs lockfileVersion 2 or 3.');
  }
  /** @type {Record<string, Record<string, unknown>>} */
  const kept = {};
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '') {
      const root = { ...entry };
      delete root.devDependencies;
      kept[path] = root;
    } else if (entry.dev !== true) {
      kept[path] = entry;
    }
  }
  return { ...lock, packages: kept };
}

/**
 * The tarball that `npm pack --json` describes: its file name and the paths of the files in it.
 * npm 11 and older print an array with an entry per package; npm 12 prints an object keyed by
 * the package's name. Either way one package is packed here.
 *
 * @param {string} output - What `npm pack --json` printed
 * @returns {{ filename: string, files: string[] }}
 */
export function packedTarball(output) {
  const parsed = JSON.parse(output);
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === 'object'
      ? Object.values(parsed)
      : [];
  const [entry] = entries;
  if (entries.length !== 1 || !Array.isArray(entry?.files)) {
    throw new Error(`npm pack --json did not describe one package with its files: ${output.slice(0, 200)}`);
  }
  return { filename: String(entry.filename), files: entry.files.map((file) => file.path) };
}
