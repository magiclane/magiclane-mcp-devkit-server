// Refreshes the bundled copy of the Magic Lane engine style JSON Schema from the
// developer portal. Run `npm run schema:refresh` after a Studio release, review the
// diff, and commit. The copy lives in src/resources/ and is inlined into dist/ by rollup.
//
// With `--check` (`npm run schema:check`) nothing is written: the published schema is
// compared with the bundled copy, and the script fails when they differ, naming where.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const URL = 'https://developer.magiclane.com/docs/schemas/engine-style.schema.json';
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'resources', 'engine-style.schema.json');
const check = process.argv.includes('--check');
const tag = check ? '[schema:check]' : '[schema:refresh]';

/** How many differing places a check names before it only counts them. */
const MAX_NAMED = 20;

/**
 * The places where two JSON values differ, as JSON Pointers with what differs there.
 * @param {unknown} bundled
 * @param {unknown} published
 * @param {string} at
 * @returns {string[]}
 */
function differences(bundled, published, at = '') {
  const isObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null;
  if (!isObject(bundled) || !isObject(published) || Array.isArray(bundled) !== Array.isArray(published)) {
    return JSON.stringify(bundled) === JSON.stringify(published) ? [] : [`${at || '/'}: the values differ`];
  }
  const found = [];
  for (const key of new Set([...Object.keys(bundled), ...Object.keys(published)])) {
    const path = `${at}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    if (!(key in published)) found.push(`${path}: only in the bundled copy`);
    else if (!(key in bundled)) found.push(`${path}: only in the published schema`);
    else found.push(...differences(bundled[key], published[key], path));
  }
  return found;
}

const res = await fetch(URL);
if (!res.ok) {
  console.error(`${tag} ${URL} answered ${res.status} ${res.statusText}`);
  process.exit(1);
}
const schema = await res.json();
if (typeof schema.$id !== 'string' || !schema.$id.startsWith('urn:magiclane:schema:engine-style')) {
  console.error(`${tag} The downloaded document does not look like the engine style schema.`);
  process.exit(1);
}

if (check) {
  const found = differences(JSON.parse(readFileSync(target, 'utf8')), schema);
  if (found.length === 0) {
    console.log(`${tag} The bundled copy holds what ${URL} serves ($id ${schema.$id}).`);
  } else {
    console.error(`${tag} The bundled copy differs from ${URL} in ${found.length} place(s):`);
    for (const line of found.slice(0, MAX_NAMED)) console.error(`  ${line}`);
    if (found.length > MAX_NAMED) console.error(`  ... and ${found.length - MAX_NAMED} more`);
    // Not process.exit: on Windows, leaving while the connection is still closing ends in a crash.
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, JSON.stringify(schema, null, 2) + '\n');
  console.log(`${tag} Wrote ${target} ($id ${schema.$id})`);
}
