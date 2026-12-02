/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * npm's prepublishOnly: refuses `npm publish` run in the project folder. Such a publish packs
 * whatever the folder holds, past every check of `npm run release`, and cannot be taken back.
 *
 * npm runs prepublishOnly only when it publishes a folder, so the way to publish is untouched:
 * `npm publish <tarball>`, of the tarball `npm run release` checked and built, runs no scripts,
 * and `npm pack`, which makes that tarball, never runs prepublishOnly. `npm publish
 * --ignore-scripts` in the folder still gets past this: it guards against a habit, not against
 * a choice.
 */
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// The name npm pack gives the tarball, as scripts/release.js prints it.
const tarball = `${pkg.name.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`;

console.error(
  '[publish] Publishing the project folder is refused: it would skip the checks of the release.\n' +
    `[publish] Run npm run release, then publish the tarball it checked: npm publish ${tarball}`
);
process.exit(1);
