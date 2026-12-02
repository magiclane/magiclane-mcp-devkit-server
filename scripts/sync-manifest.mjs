/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Keeps manifest.json's `version` and `tools` in step with the server. The
 * version comes from package.json; the tool list from the tool classes
 * themselves (every toolset, as the stdio server registers them), so the MCPB
 * manifest can never name a tool the server does not have, or miss one. The
 * manifest's descriptions are short ones written for the extension's page:
 * a tool already listed keeps its own, a new tool gets the first sentence of
 * the description the server gives the model.
 *
 *   node scripts/sync-manifest.mjs          rewrite manifest.json
 *   node scripts/sync-manifest.mjs --check  exit 1 when manifest.json is stale
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { format, resolveConfig } from 'prettier';
import { register } from 'tsx/esm/api';

// tsx compiles the TypeScript sources on the fly (same as `npm run dev`).
register();
const { createTools } = await import('../src/tools/index.ts');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

const manifestPath = 'manifest.json';
const current = readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(current);

/** The first sentence of a tool description, for a tool the manifest does not list yet. */
const firstSentence = (text) => /^.*?[.!?](?=\s|$)/s.exec(text.trim())?.[0].replace(/\s+/g, ' ') ?? text.trim();
const listed = new Map((manifest.tools ?? []).map((tool) => [tool.name, tool.description]));

const expected = {
  ...manifest,
  version: pkg.version,
  tools: createTools().map((tool) => ({
    name: tool.name,
    description: listed.get(tool.name) ?? firstSentence(tool.description),
  })),
};
// Format exactly as `npm run format` would, with the file's own line endings,
// so a synced manifest also passes `prettier --check`.
const formatted = await format(JSON.stringify(expected, null, 2), {
  ...(await resolveConfig(manifestPath)),
  filepath: manifestPath,
});
const next = current.includes('\r\n') ? formatted.replace(/\r?\n/g, '\r\n') : formatted;

if (process.argv.includes('--check')) {
  if (current !== next) {
    console.error('manifest.json is out of date: run `npm run sync:manifest`.');
    process.exit(1);
  }
  console.log('manifest.json matches the server.');
} else if (current !== next) {
  writeFileSync(manifestPath, next);
  console.log('manifest.json updated.');
} else {
  console.log('manifest.json already up to date.');
}
