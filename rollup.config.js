/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import typescript from '@rollup/plugin-typescript';
import json from '@rollup/plugin-json';
import { readFileSync } from 'fs';
import { builtinModules } from 'module';
import { relative } from 'path';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

// External dependencies - not bundled
const externalDeps = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.peerDependencies || {})];

// Match Node built-ins, package names and their deep imports. Everything that is not
// a relative import stays external, so no node-resolve plugin is needed.
const builtins = new Set(builtinModules);
const external = (id) => {
  if (id.startsWith('node:') || builtins.has(id)) return true;
  return externalDeps.some((dep) => id === dep || id.startsWith(dep + '/'));
};

/**
 * Passes rollup's warnings on, and fails the build on an import that is left unresolved. With
 * no node-resolve plugin, that is every import that is not relative, a Node built-in or a
 * package in "dependencies": a dev dependency, or a package that only comes with another one.
 * Rollup would keep it in the bundle as it is and build, and the server would then fail to
 * start where only the dependencies are installed (npx, the .mcpb, the Docker image).
 *
 * @param {import('rollup').RollupLog} warning - What rollup warns of
 * @param {(warning: import('rollup').RollupLog) => void} warn - Rollup's own handler
 */
const onwarn = (warning, warn) => {
  if (warning.code === 'UNRESOLVED_IMPORT') {
    throw new Error(
      `"${warning.exporter}" is imported by ${relative('.', warning.id)}, but it is not in the dependencies of ` +
        'package.json, so the built server could not load it. Add it to "dependencies", or do not import it.'
    );
  }
  warn(warning);
};

const plugins = () => [
  // The engine style JSON schema (src/resources/) is inlined into the bundle so the
  // published package needs no extra files next to dist/.
  json({ compact: true }),
  typescript({
    tsconfig: './tsconfig.json',
    declaration: false,
    declarationMap: false,
    declarationDir: undefined,
  }),
];

export default [
  // Stdio server (default)
  {
    input: 'src/bin/devkit-server.ts',
    output: {
      file: 'dist/devkit-server.esm.js',
      format: 'esm',
      sourcemap: true,
      banner: '#!/usr/bin/env node',
    },
    external,
    onwarn,
    plugins: plugins(),
  },
  // HTTP server
  {
    input: 'src/bin/devkit-server-http.ts',
    output: {
      file: 'dist/devkit-server-http.esm.js',
      format: 'esm',
      sourcemap: true,
      banner: '#!/usr/bin/env node',
    },
    external,
    onwarn,
    plugins: plugins(),
  },
];
