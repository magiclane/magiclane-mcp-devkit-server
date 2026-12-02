/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Release pipeline, from a clean git checkout with a CHANGELOG.md entry for
 * this version dated today (both checked first): clean install from the
 * lockfile -> every local gate -> audit -> build -> production install, on
 * which both bundles must start -> npm tarball, with the production part of
 * the lockfile as npm-shrinkwrap.json -> dev install restored. The Claude
 * Desktop extension (.mcpb) is built by the Build MCPB workflow
 * (.github/workflows/build-mcpb.yml), which attaches it to the GitHub release.
 * Usage: node scripts/release.js
 */
import { execSync } from 'node:child_process';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { changelogProblem, localDate } from './changelog.mjs';
import { SHRINKWRAP, packedTarball, productionShrinkwrap } from './shrinkwrap.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

const run = (cmd) => {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { stdio: 'inherit' });
};

const stop = (message) => {
  console.error(`\nnpm run release stopped: ${message}`);
  process.exit(1);
};

/** Whether this folder is the top of its own git checkout (a clone, or a submodule). */
const inGitCheckout = () => {
  try {
    const top = execSync('git rev-parse --show-toplevel', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    return same(realpathSync(top), realpathSync(process.cwd()));
  } catch {
    return false;
  }
};

if (!inGitCheckout()) stop('it needs a git checkout of this project, run from its top folder.');

// What ships is what is committed: an edited or untracked file would go into
// the bundle unseen, and a publish to the registry cannot be taken back.
const changes = execSync('git status --porcelain', { stdio: ['ignore', 'pipe', 'ignore'] })
  .toString()
  .trim();
if (changes !== '') stop(`it needs a clean working tree; commit or remove these first:\n${changes}`);

// What ships is described in CHANGELOG.md, whose entry for this version must
// be dated today, with nothing left waiting under "Unreleased".
const changelog = changelogProblem(readFileSync('CHANGELOG.md', 'utf8'), pkg.version, localDate());
if (changelog !== undefined) stop(changelog);

run('npm ci'); // 1. exact dev install from package-lock.json
run('npm run check'); // 2. the local gates: types, lint, format, spelling, manifest, tests + 100% coverage
run('npm audit --omit=dev'); // 3. no known advisories in what ships
run('npm run build'); // 4. dist/
let packProblem;
try {
  run('npm ci --omit=dev --ignore-scripts'); // 5. production node_modules only, as npx users get them
  run('node scripts/smoke.mjs'); // 6. both bundles start and answer there, with a fake key
  // 7. npm tarball (`files` allowlist); dist/ is already built. npm never publishes package-lock.json
  //    and ignores an installed package's lockfile, but honours its npm-shrinkwrap.json: written from
  //    the production part of the lockfile, it gives npx users the dependency versions checked above.
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  writeFileSync(SHRINKWRAP, `${JSON.stringify(productionShrinkwrap(lock), null, 2)}\n`);
  console.log(`\n> npm pack --ignore-scripts --json   (with ${SHRINKWRAP})`);
  // npm 12 prints an object keyed by the package name where older npm printed an array.
  const packed = packedTarball(
    execSync('npm pack --ignore-scripts --json', { stdio: ['ignore', 'pipe', 'inherit'] }).toString()
  );
  if (!packed.files.includes(SHRINKWRAP)) {
    packProblem = `the npm tarball ${packed.filename} holds no ${SHRINKWRAP}; do not publish it.`;
  }
} finally {
  // The shrinkwrap goes before the dev install is restored: npm would install from it, and it has no devDeps.
  rmSync(SHRINKWRAP, { force: true });
  run('npm ci'); // 8. restore devDeps so the working tree stays usable, whatever happened above
}
if (packProblem !== undefined) stop(packProblem);

// Publishing stays a manual step: it cannot be taken back, and it needs the
// maintainer's own npm login (and its two-factor code).
const tarball = `${pkg.name.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`;
console.log(`
Built, nothing published:
  ${tarball}   the npm package, its dependencies pinned by ${SHRINKWRAP}

To publish ${pkg.version}:
  1. npm:    npm publish ${tarball}
             (publishes this checked tarball as it is; publishConfig makes it public;
             needs \`npm login\` with publish rights on the @magiclane scope)
  2. GitHub: create a release v${pkg.version} from this commit. The Build MCPB workflow then
             builds the Claude Desktop extension (.mcpb) and attaches it to the release.
`);
